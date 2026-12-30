import { addDays } from "./dates";
import { bankKind } from "./bank-kind";
import type { Account } from "@/server/accounts";

export const DEFAULT_BUFFER = 500;
export const DEFAULT_LEAD = 7;
export type CardFunding = {
  card_id: string;
  funding_account_id: string | null;
  basis: "statement" | "minimum" | "recurring";
  handled_date: string | null;
};
export type AlertSettings = { buffer: number; lead_business_days: number; cards: CardFunding[] };
export type Payment = {
  id: string; name: string; date: string; account_id: string | null; amount: number | null;
  source: "recurring" | "card";
  /** Card due dates are projected from the stored due day, not a statement file. */
  date_estimated?: boolean;
  /** Statement and minimum amounts are the recorded profile values, not a live issuer pull. */
  amount_source?: "recorded_statement" | "recorded_minimum" | "recurring" | null;
};

// Weekdays only; bank holidays and cutoff times are not modeled. The default
// seven weekdays includes a two-weekday cushion beyond a five-day transfer.
export function shiftBusinessDays(date: string, days: number) {
  let d = date;
  const sign = Math.sign(days);
  for (let n = Math.abs(days); n > 0;) {
    d = addDays(d, sign);
    const weekday = new Date(d + "T00:00:00Z").getUTCDay();
    if (weekday !== 0 && weekday !== 6) n--;
  }
  return d;
}

export type BankAccount = Pick<Account,"account_id"|"name"|"kind"|"account_type"|"balance"|"balance_date"|"active"|"next_due_date"|"due_date_estimated"|"statement_balance"|"minimum_payment">;
export type BankAlert = {
  id: string; kind: "shortfall" | "buffer" | "stale" | "unassigned" | "unknown_amount" | "due";
  severity: "urgent" | "warning" | "notice";
  account_id: string | null; name: string; date: string | null; start_by: string | null;
  amount: number | null; projected: number | null; payments: Payment[];
};
const cents = (x: number) => Math.round(x * 100);
const dollars = (x: number) => x / 100;

export function bankAlerts(accounts: BankAccount[], recurring: Payment[], settings: AlertSettings, today: string) {
  const end = shiftBusinessDays(today, settings.lead_business_days);
  const eligible = accounts.filter(a => a.active && a.kind === "cash");
  const active = new Set(eligible.map(a => a.account_id));
  // Only actual cash debits, never purchases charged to a credit card. Unknown
  // payors stay unassigned, rather than assuming a particular checking account.
  const payments = recurring.filter(p => p.date >= today && p.date <= end)
    .filter(p => !accounts.some(a => a.account_id === p.account_id && a.kind === "credit"))
    .map(p => ({...p, account_id: p.account_id && active.has(p.account_id) ? p.account_id : null}));
  for (const card of accounts.filter(a => a.active && a.kind === "credit")) {
    const date = card.next_due_date;
    if (!date || date < today || date > end) continue;
    const config = settings.cards.find(c => c.card_id === card.account_id);
    if (config?.handled_date === date || config?.basis === "recurring") continue;
    const basis = config?.basis === "minimum" ? "minimum" : "statement";
    const raw = basis === "minimum" ? card.minimum_payment : card.statement_balance;
    const amount = raw != null && raw >= 0 ? raw : null;
    if (amount === 0 || (amount === null && card.balance_date && card.balance <= 0)) continue;
    payments.push({ id: "card:" + card.account_id + ":" + date, name: card.name, date,
      account_id: config?.funding_account_id && active.has(config.funding_account_id) ? config.funding_account_id : null,
      amount, source: "card", date_estimated: card.due_date_estimated !== false,
      amount_source: amount == null ? null : basis === "minimum" ? "recorded_minimum" : "recorded_statement" });
  }
  payments.sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const alerts: BankAlert[] = [];
  const start = (d: string) => shiftBusinessDays(d, -settings.lead_business_days);
  for (const p of payments) {
    if (!p.account_id || p.amount === null) {
      alerts.push({id: p.id, kind: !p.account_id ? "unassigned" : "unknown_amount", severity: "warning",
        account_id: p.account_id, name: p.name, date: p.date, start_by: start(p.date),
        amount: p.amount, projected: null, payments: [p]});
    }
  }
  for (const a of eligible) {
    const assigned = payments.filter(p => p.account_id === a.account_id);
    // Monitor checking accounts and any cash account specifically used to fund a payment.
    if (bankKind(a) !== "Checking" && !assigned.length) continue;
    const fresh = a.balance_date === today || a.balance_date === addDays(today,-1);
    if (!fresh) {
      alerts.push({id: "stale:" + a.account_id, kind: "stale", severity: "warning", account_id: a.account_id,
        name: a.name, date: a.balance_date, start_by: null, amount: null, projected: null, payments: assigned});
    }
    if (!a.balance_date || a.balance_date > today) continue;
    const balance = cents(a.balance);
    const buffer = cents(settings.buffer);
    let projected = balance;
    let firstRisk: string | null = balance < buffer ? today : null;
    const known = assigned.filter(p => p.amount !== null);
    for (const p of known) {
      projected -= cents(p.amount!);
      if (projected < buffer && firstRisk === null) firstRisk = p.date;
    }
    if (projected < buffer || projected < 0) {
      alerts.push({id: "fund:" + a.account_id, kind: projected < 0 ? "shortfall" : "buffer",
        severity: projected < 0 ? "urgent" : "warning", account_id: a.account_id, name: a.name,
        date: firstRisk, start_by: firstRisk ? start(firstRisk) : null,
        amount: dollars(Math.max(0, buffer - projected)), projected: dollars(projected), payments: known});
    } else if (known.length) {
      alerts.push({id: "due:" + a.account_id, kind: "due", severity: "notice", account_id: a.account_id, name: a.name,
        date: known[0].date, start_by: start(known[0].date), amount: dollars(balance-projected),
        projected: dollars(projected), payments: known});
    }
  }
  const rank = {urgent:0,warning:1,notice:2};
  return {today, through: end, payments, alerts: alerts.sort((a,b) => rank[a.severity]-rank[b.severity] || (a.date??"").localeCompare(b.date??""))};
}
