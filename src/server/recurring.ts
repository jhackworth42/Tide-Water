import { addDays, addMonths, dayOfMonth, diffDays } from "@/lib/dates";
import { groupBy } from "@/lib/group";
import { sql, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

export const CADENCES = ["weekly", "biweekly", "monthly", "quarterly", "semiannual", "annual"] as const;
export type Cadence = (typeof CADENCES)[number];
export type RecurringItem = {
  recurring_id: string;
  name: string;
  item_type: "bill" | "subscription" | "income";
  merchant_match: string | null;
  category_id: string | null;
  category_name: string | null;
  icon: string | null;
  color: string | null;
  account_id: string | null;
  account_name: string | null;
  /** Always positive; `item_type` says whether it is money in or out. */
  amount: number;
  cadence: Cadence;
  next_due_date: string;
  status: "active" | "paused" | "canceled";
  notes: string | null;
  last_paid_date: string | null;
  last_paid_amount: number | null;
  previous_amount: number | null;
  monthly_amount: number;
  annual_amount: number;
  days_until_due: number;
};
export type RecurringInput = Partial<
  Pick<RecurringItem, "name" | "item_type" | "merchant_match" | "category_id" | "account_id" | "amount" | "cadence"
    | "next_due_date" | "status" | "notes">
>;

const PER_YEAR: Record<Cadence, number> = {
  weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, semiannual: 2, annual: 1,
};
const MONTHS: Partial<Record<Cadence, number>> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

function step(date: string, cadence: Cadence, n: number, anchorDay: number) {
  const months = MONTHS[cadence];
  return months ? addMonths(date, months * n, anchorDay) : addDays(date, (cadence === "weekly" ? 7 : 14) * n);
}

/** First due date on or after `from`, counting forward from a known one. */
export function nextDue(anchor: string, cadence: Cadence, from: string): string {
  const day = dayOfMonth(anchor);
  let n = 0;
  let date = anchor;
  while (date < from) date = step(anchor, cadence, ++n, day);
  return date;
}

const FIELDS = [
  "name", "item_type", "merchant_match", "category_id", "account_id", "amount", "cadence", "next_due_date",
  "status", "notes",
] as const;

type Row = Omit<RecurringItem, "monthly_amount" | "annual_amount" | "days_until_due">;

export async function listRecurring(status?: RecurringItem["status"]): Promise<RecurringItem[]> {
  const today = await getToday();
  const rows = await sql<Row>(
    `select r.recurring_id, r.name, r.item_type, r.merchant_match, r.category_id, c.name as category_name, c.icon,
       c.color, r.account_id, coalesce(p.nickname, a.account_name) as account_name, r.amount, r.cadence,
       r.next_due_date, r.status, r.notes, paid.txn_date as last_paid_date, abs(paid.amount) as last_paid_amount,
       (select abs(t.amount) from transactions t where t.recurring_id = r.recurring_id
          and abs(t.amount) <> abs(paid.amount) order by t.txn_date desc limit 1) as previous_amount
     from recurring_items r
     left join categories c on c.category_id = r.category_id
     left join accounts a on a.account_id = r.account_id
     left join account_profiles p on p.account_id = r.account_id
     left join lateral (select t.txn_date, t.amount from transactions t
       where t.recurring_id = r.recurring_id order by t.txn_date desc limit 1) paid on true
     where $1::text is null or r.status = $1`,
    [status ?? null],
  );
  return rows
    .map((r) => {
      let next = nextDue(r.next_due_date, r.cadence, today);
      // A payment that already posted for this date (or a few days early) settles it.
      if (r.last_paid_date && diffDays(r.last_paid_date, next) <= 3) next = nextDue(r.next_due_date, r.cadence, addDays(next, 1));
      return {
        ...r,
        next_due_date: next,
        days_until_due: diffDays(today, next),
        monthly_amount: round2((r.amount * PER_YEAR[r.cadence]) / 12),
        annual_amount: round2(r.amount * PER_YEAR[r.cadence]),
      };
    })
    .sort((a, b) => a.next_due_date.localeCompare(b.next_due_date) || b.amount - a.amount);
}

export async function getRecurring() {
  const items = await listRecurring();
  const active = items.filter((i) => i.status === "active");
  const total = (types: RecurringItem["item_type"][], f: (i: RecurringItem) => number) =>
    round2(active.filter((i) => types.includes(i.item_type)).reduce((s, i) => s + f(i), 0));
  return {
    items,
    totals: {
      monthly: total(["bill", "subscription"], (i) => i.monthly_amount),
      annual: total(["bill", "subscription"], (i) => i.annual_amount),
      subscriptions_monthly: total(["subscription"], (i) => i.monthly_amount),
      subscriptions_annual: total(["subscription"], (i) => i.annual_amount),
      bills_monthly: total(["bill"], (i) => i.monthly_amount),
      income_monthly: total(["income"], (i) => i.monthly_amount),
      active: active.length,
    },
  };
}

export type Upcoming = { date: string; recurring_id: string; name: string; item_type: RecurringItem["item_type"];
  amount: number; icon: string | null; color: string | null; account_name: string | null };

/** Every active due date in the next `days` days, repeats included. */
export function upcomingFrom(items: RecurringItem[], days: number): Upcoming[] {
  const out: Upcoming[] = [];
  for (const i of items) {
    if (i.status !== "active") continue;
    const end = addDays(i.next_due_date, days - i.days_until_due);
    const day = dayOfMonth(i.next_due_date);
    for (let n = 0, d = i.next_due_date; d <= end; d = step(i.next_due_date, i.cadence, ++n, day)) {
      out.push({ date: d, recurring_id: i.recurring_id, name: i.name, item_type: i.item_type, amount: i.amount,
        icon: i.icon, color: i.color, account_name: i.account_name });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

export async function getRecurringItem(id: string) {
  const item = (await listRecurring()).find((r) => r.recurring_id === id);
  if (!item) throw notFound("Recurring item");
  const payments = await sql<{ transaction_id: string; txn_date: string; merchant: string; amount: number }>(
    `select transaction_id, txn_date, merchant, amount from transactions where recurring_id = $1 order by txn_date desc limit 24`,
    [id],
  );
  return { ...item, payments };
}

/** This month's recurring charges: already paid, and still expected. */
export async function recurringMonth() {
  const today = await getToday();
  const start = `${today.slice(0, 7)}-01`;
  const items = (await listRecurring("active")).filter((i) => i.item_type !== "income");
  const paid = items.filter((i) => i.last_paid_date && i.last_paid_date >= start);
  const due = items.filter((i) => !paid.includes(i) && i.next_due_date.slice(0, 7) === today.slice(0, 7));
  const changed = items.filter((i) => i.last_paid_amount != null && i.previous_amount != null && i.last_paid_amount !== i.previous_amount);
  return {
    paid: paid.map((i) => ({ recurring_id: i.recurring_id, name: i.name, amount: i.last_paid_amount, date: i.last_paid_date })),
    due: due.map((i) => ({ recurring_id: i.recurring_id, name: i.name, amount: i.amount, date: i.next_due_date })),
    price_changes: changed.map((i) => ({
      recurring_id: i.recurring_id, name: i.name, previous: i.previous_amount, current: i.last_paid_amount,
      change: round2((i.last_paid_amount ?? 0) - (i.previous_amount ?? 0)),
    })),
  };
}

export async function saveRecurring(id: string | null, input: RecurringInput) {
  const stored = id
    ? (await sql<Record<string, unknown>>(`select ${FIELDS.join(", ")} from recurring_items where recurring_id = $1`, [id]))[0]
    : { item_type: "subscription", cadence: "monthly", status: "active" };
  if (!stored) throw notFound("Recurring item");
  const next: Record<string, unknown> = { ...stored, ...input };
  if (!next.name || next.amount === undefined || !next.next_due_date) {
    throw badRequest("A recurring item needs a name, an amount and a next due date");
  }
  const key = id ?? newId("rec");
  await sql(
    `insert into recurring_items (recurring_id, ${FIELDS.join(", ")}) values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(", ")})
     on conflict (recurring_id) do update set ${FIELDS.map((f) => `${f} = excluded.${f}`).join(", ")}, is_sample = false`,
    [key, ...FIELDS.map((f) => next[f] ?? null)],
  );
  await linkRecurring(sql, { recurring_id: key });
  return getRecurringItem(key);
}

export async function deleteRecurring(id: string) {
  await getRecurringItem(id);
  await sql("delete from recurring_items where recurring_id = $1", [id]);
  return { deleted: id };
}

/**
 * Links unlinked transactions to recurring items: same merchant text, same direction,
 * same account when the item names one, and an amount within 35%.
 */
export async function linkRecurring(q: Query, only: { recurring_id?: string; transaction_ids?: string[] } = {}) {
  const rows = await q(
    `update transactions t set recurring_id = m.recurring_id from (
       select distinct on (t2.transaction_id) t2.transaction_id, r.recurring_id
       from transactions t2 join recurring_items r
         on r.status <> 'canceled' and coalesce(r.merchant_match, r.name) <> ''
        and (strpos(lower(t2.merchant), lower(coalesce(r.merchant_match, r.name))) > 0
          or strpos(lower(coalesce(t2.merchant_raw, '')), lower(coalesce(r.merchant_match, r.name))) > 0)
        and (r.account_id is null or r.account_id = t2.account_id)
        and (r.item_type = 'income') = (t2.amount > 0)
        and abs(abs(t2.amount) - r.amount) <= greatest(r.amount * 0.35, 1)
       where t2.recurring_id is null
         and ($1::text is null or r.recurring_id = $1)
         and ($2::varchar[] is null or t2.transaction_id = any($2::varchar[]))
       order by t2.transaction_id, abs(abs(t2.amount) - r.amount)
     ) m where t.transaction_id = m.transaction_id returning t.transaction_id`,
    [only.recurring_id ?? null, only.transaction_ids ?? null],
  );
  return rows.length;
}

export type RecurringSuggestion = {
  name: string; amount: number; cadence: Cadence; next_due_date: string; account_id: string;
  category_id: string | null; item_type: RecurringItem["item_type"]; occurrences: number;
};

const GAPS: [Cadence, number, number][] = [
  ["weekly", 6, 8], ["biweekly", 13, 16], ["monthly", 26, 35], ["quarterly", 85, 97], ["annual", 355, 375],
];

/** Untracked merchants that charge a steady amount at a steady interval. */
export async function detectRecurring(): Promise<RecurringSuggestion[]> {
  const today = await getToday();
  const rows = await sql<{ merchant: string; account_id: string; txn_date: string; amount: number; category_id: string | null; kind: string | null }>(
    `select t.merchant, t.account_id, t.txn_date, t.amount, t.category_id, c.kind from transactions t
     left join categories c on c.category_id = t.category_id
     where t.recurring_id is null and t.txn_date >= $1 and coalesce(c.kind, 'expense') <> 'transfer'
     order by t.txn_date`,
    [addDays(today, -400)],
  );
  const out: RecurringSuggestion[] = [];
  for (const list of groupBy(rows, (r) => `${r.merchant}|${r.account_id}|${r.amount > 0}`).values()) {
    if (list.length < 3) continue;
    const gaps = list.slice(1).map((r, i) => diffDays(list[i].txn_date, r.txn_date));
    const cadence = GAPS.find(([, lo, hi]) => gaps.every((g) => g >= lo && g <= hi))?.[0];
    if (!cadence) continue;
    const last = list[list.length - 1];
    const sizes = list.map((r) => Math.abs(r.amount));
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    if (sizes.some((s) => Math.abs(s - mean) > mean * 0.2)) continue;
    const next = step(last.txn_date, cadence, 1, dayOfMonth(last.txn_date));
    if (diffDays(next, today) > 14) continue;
    out.push({
      name: last.merchant, amount: Math.abs(last.amount), cadence, next_due_date: next, account_id: last.account_id,
      category_id: last.category_id, item_type: last.amount > 0 ? "income" : "subscription", occurrences: list.length,
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}
