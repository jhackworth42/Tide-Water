import { bankAlerts, DEFAULT_BUFFER, DEFAULT_LEAD, type AlertSettings, type CardFunding, type Payment } from "@/lib/bank-alerts";
import { listAccounts } from "./accounts";
import { listRecurring, upcomingFrom } from "./recurring";
import { getSetting, getToday, setSetting } from "./settings";
import { badRequest } from "./errors";

const KEY = "bank_alert_settings";
async function settings(): Promise<AlertSettings> {
  const stored = await getSetting<Partial<AlertSettings>>(KEY);
  return {
    buffer: stored?.buffer ?? DEFAULT_BUFFER,
    lead_business_days: stored?.lead_business_days ?? DEFAULT_LEAD,
    cards: Array.isArray(stored?.cards) ? stored.cards : [],
  };
}

export async function getBankAlerts() {
  const [today, config, accounts, recurring] = await Promise.all([getToday(), settings(), listAccounts(), listRecurring("active")]);
  // The recurrence helper expands repeated weekly payments; 30 calendar days
  // covers the allowed lead window. Resolve account IDs rather than names.
  const known = new Map(recurring.map(r => [r.recurring_id, r]));
  const payments: Payment[] = upcomingFrom(recurring, 30).filter(p => p.item_type !== "income").map(p => ({
    id: "bill:" + p.recurring_id + ":" + p.date, name: p.name, date: p.date, amount: p.amount,
    account_id: known.get(p.recurring_id)?.account_id ?? null, source: "recurring", amount_source: "recurring",
  }));
  return { settings: config, ...bankAlerts(accounts, payments, config, today) };
}

export async function updateBankAlertSettings(input: { buffer?: number; lead_business_days?: number; card?: CardFunding }) {
  const current = await settings();
  const {card, ...rest} = input;
  const next = { ...current, ...rest };
  if (card) {
    const accounts = await listAccounts();
    if (!accounts.some(a => a.account_id === card.card_id && a.kind === "credit")) throw badRequest("Choose an active credit card");
    if (card.funding_account_id && !accounts.some(a => a.account_id === card.funding_account_id && a.kind === "cash")) throw badRequest("Choose an active cash account");
    const currentCard = accounts.find(a => a.account_id === card.card_id)!;
    if (card.handled_date !== null && card.handled_date !== currentCard.next_due_date &&
      card.handled_date !== current.cards.find(c => c.card_id === card.card_id)?.handled_date) throw badRequest("Choose the currently scheduled due date");
    next.cards = [...current.cards.filter(c => c.card_id !== card.card_id), card];
  }
  // Defensive validation for programmatic callers besides the HTTP schema.
  if (!Number.isFinite(next.buffer) || next.buffer < 0 || next.buffer > 100000 ||
      !Number.isInteger(next.lead_business_days) || next.lead_business_days < 3 || next.lead_business_days > 14) throw badRequest("Invalid warning settings");
  await setSetting(KEY, next);
  return getBankAlerts();
}
