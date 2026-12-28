import { addDays, addMonths, diffDays } from "@/lib/dates";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

export const CREDIT_CADENCES = ["monthly", "quarterly", "semiannual", "annual", "one_time"] as const;
type CreditCadence = (typeof CREDIT_CADENCES)[number];
export type CardCredit = {
  credit_id: string;
  account_id: string;
  account_name: string | null;
  name: string;
  category: string;
  amount_total: number;
  amount_used: number;
  remaining: number;
  cadence: CreditCadence;
  period_start: string;
  expires_on: string;
  days_left: number;
  auto_renew: boolean;
  status: "available" | "used" | "expired";
  annual_value: number;
  notes: string | null;
};
export type CardCreditInput = Partial<
  Pick<CardCredit, "account_id" | "name" | "category" | "amount_total" | "amount_used" | "cadence" | "period_start"
    | "expires_on" | "auto_renew" | "notes">
>;

const MONTHS: Record<Exclude<CreditCadence, "one_time">, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
const FIELDS = [
  "account_id", "name", "category", "amount_total", "amount_used", "cadence", "period_start", "expires_on",
  "auto_renew", "notes",
] as const;

type Row = Omit<CardCredit, "remaining" | "days_left" | "status" | "annual_value">;

/** A credit whose period has ended starts a fresh one with nothing used, if it renews. */
export function currentPeriod<T extends Pick<Row, "cadence" | "period_start" | "expires_on" | "auto_renew" | "amount_used">>(
  credit: T,
  today: string,
): T {
  if (credit.expires_on >= today || !credit.auto_renew || credit.cadence === "one_time") return credit;
  const months = MONTHS[credit.cadence];
  const anchor = addDays(credit.expires_on, 1);
  let n = 0;
  while (addDays(addMonths(anchor, months * (n + 1)), -1) < today) n++;
  return {
    ...credit,
    amount_used: 0,
    period_start: addMonths(anchor, months * n),
    expires_on: addDays(addMonths(anchor, months * (n + 1)), -1),
  };
}

function shape(row: Row, today: string): CardCredit {
  const c = currentPeriod(row, today);
  const remaining = round2(Math.max(0, c.amount_total - c.amount_used));
  return {
    ...c,
    remaining,
    days_left: diffDays(today, c.expires_on),
    status: remaining === 0 ? "used" : c.expires_on < today ? "expired" : "available",
    annual_value: round2(c.cadence === "one_time" ? c.amount_total : (c.amount_total * 12) / MONTHS[c.cadence]),
  };
}

export async function listCardCredits(accountId?: string): Promise<CardCredit[]> {
  const today = await getToday();
  const rows = await sql<Row>(
    `select k.credit_id, ${FIELDS.map((f) => `k.${f}`).join(", ")}, coalesce(p.nickname, a.account_name) as account_name
     from card_credits k left join accounts a on a.account_id = k.account_id
     left join account_profiles p on p.account_id = k.account_id
     where $1::varchar is null or k.account_id = $1`,
    [accountId ?? null],
  );
  return rows
    .map((r) => shape(r, today))
    .sort((a, b) => a.expires_on.localeCompare(b.expires_on) || b.remaining - a.remaining);
}

export async function getCardCredits(accountId?: string) {
  const items = await listCardCredits(accountId);
  const open = items.filter((c) => c.status === "available");
  return {
    items,
    totals: {
      remaining: round2(open.reduce((s, c) => s + c.remaining, 0)),
      used: round2(items.reduce((s, c) => s + Math.min(c.amount_used, c.amount_total), 0)),
      annual_value: round2(items.reduce((s, c) => s + c.annual_value, 0)),
      expiring_30d: round2(open.filter((c) => c.days_left <= 30).reduce((s, c) => s + c.remaining, 0)),
    },
  };
}

export async function getCardCredit(id: string) {
  const c = (await listCardCredits()).find((x) => x.credit_id === id);
  if (!c) throw notFound("Card credit");
  return c;
}

export async function saveCardCredit(id: string | null, input: CardCreditInput) {
  const today = await getToday();
  const base: CardCreditInput = id
    ? await getCardCredit(id)
    : { category: "other", amount_used: 0, cadence: "annual", auto_renew: true, period_start: today };
  const next = { ...base, ...input };
  if (!next.account_id || !next.name || next.amount_total === undefined) {
    throw badRequest("A card credit needs a card, a name and an amount");
  }
  next.expires_on ??= addDays(addMonths(next.period_start!, next.cadence === "one_time" ? 12 : MONTHS[next.cadence!]), -1);
  if (next.expires_on < next.period_start!) throw badRequest("The credit expires before it starts");
  const [account] = await sql("select 1 from accounts where account_id = $1", [next.account_id]);
  if (!account) throw badRequest(`There is no account "${next.account_id}"`);
  const key = id ?? newId("credit");
  await sql(
    `insert into card_credits (credit_id, ${FIELDS.join(", ")}) values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(", ")})
     on conflict (credit_id) do update set ${FIELDS.map((f) => `${f} = excluded.${f}`).join(", ")}, is_sample = false`,
    [key, ...FIELDS.map((f) => next[f] ?? null)],
  );
  return getCardCredit(key);
}

export async function deleteCardCredit(id: string) {
  await getCardCredit(id);
  await sql("delete from card_credits where credit_id = $1", [id]);
  return { deleted: id };
}
