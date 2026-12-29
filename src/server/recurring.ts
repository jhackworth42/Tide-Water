import { addDays, addMonths, dayOfMonth, diffDays } from "@/lib/dates";
import { sql, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";
import { detectSeries, seriesState, type CountedTxn, type DetectedSeries } from "./recurring-detect";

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
  next_due_date: string | null;
  status: "active" | "paused" | "canceled" | "stopped";
  notes: string | null;
  last_paid_date: string | null;
  last_paid_amount: number | null;
  previous_amount: number | null;
  monthly_amount: number;
  annual_amount: number;
  days_until_due: number;
  series_key: string | null;
  ignored: boolean;
  detected: boolean;
  times_seen: number | null;
  first_seen: string | null;
  state: "active" | "stopped" | "ignored";
  price_changed: boolean;
  is_new: boolean;
  reimbursable: boolean;
  reimburser: string | null;
  unused: boolean;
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

type Row = Omit<RecurringItem, "monthly_amount" | "annual_amount" | "days_until_due" | "state" | "price_changed" | "is_new">;

export async function listRecurring(status?: RecurringItem["status"]): Promise<RecurringItem[]> {
  const today = await getToday();
  const rows = await sql<Row>(
    `select r.recurring_id, r.name, r.item_type, r.merchant_match, r.category_id, c.name as category_name, c.icon,
       c.color, r.account_id, coalesce(p.nickname, a.account_name) as account_name, r.amount, r.cadence,
       r.next_due_date, r.status, r.notes, r.series_key, r.ignored, r.detected, r.times_seen, r.first_seen,
       r.reimbursable, r.reimburser, r.unused,
       paid.txn_date as last_paid_date, abs(paid.amount) as last_paid_amount,
       (select abs(t.amount) from transactions t where t.recurring_id = r.recurring_id
          and t.status = 'posted' and t.txn_date <= $1
          and abs(t.amount) <> abs(paid.amount) order by t.txn_date desc limit 1) as previous_amount
     from recurring_items r
     left join categories c on c.category_id = r.category_id
     left join accounts a on a.account_id = r.account_id
     left join account_profiles p on p.account_id = r.account_id
     left join lateral (select t.txn_date, t.amount from transactions t
       where t.recurring_id = r.recurring_id and t.status = 'posted' and t.txn_date <= $1
       order by t.txn_date desc limit 1) paid on true`,
    [today],
  );
  return rows
    .map((r) => {
      const missed = r.last_paid_date ? seriesState(r.last_paid_date, r.cadence, today) === "stopped" : false;
      const state: RecurringItem["state"] = r.ignored || r.status === "canceled" ? "ignored" : r.status === "paused" || missed ? "stopped" : "active";
      let next: string | null = null;
      if (state === "active" && r.next_due_date) {
        next = nextDue(r.next_due_date, r.cadence, today);
        // A payment that already posted for this date (or a few days early) settles it.
        if (r.last_paid_date && next && diffDays(r.last_paid_date, next) >= 0 && diffDays(r.last_paid_date, next) <= 3) next = nextDue(r.next_due_date, r.cadence, addDays(next, 1));
      }
      const derivedStatus: RecurringItem["status"] = state === "stopped" && r.status === "active" ? "stopped" : r.status;
      return {
        ...r,
        status: derivedStatus,
        ignored: Boolean(r.ignored),
        detected: Boolean(r.detected),
        reimbursable: Boolean(r.reimbursable),
        unused: Boolean(r.unused),
        next_due_date: next,
        days_until_due: next ? diffDays(today, next) : 0,
        monthly_amount: round2((r.amount * PER_YEAR[r.cadence]) / 12),
        annual_amount: round2(r.amount * PER_YEAR[r.cadence]),
        state,
        price_changed: r.last_paid_amount != null && r.previous_amount != null && Math.abs(r.last_paid_amount - r.previous_amount) >= 0.5,
        is_new: Boolean(r.first_seen && diffDays(r.first_seen, today) <= 60),
      };
    })
    .filter((r) => !status || r.status === status || (status === "stopped" && r.state === "stopped"))
    .sort((a, b) => (a.next_due_date ?? "9999-12-31").localeCompare(b.next_due_date ?? "9999-12-31") || b.amount - a.amount);
}

export async function getRecurring() {
  const { applyReimbursementDefaults } = await import("./reimbursements");
  await applyReimbursementDefaults();
  const items = await listRecurring();
  const active = items.filter((i) => i.state === "active");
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
    if (i.status !== "active" || i.state !== "active" || !i.next_due_date) continue;
    const end = addDays(i.next_due_date, days - i.days_until_due);
    const day = dayOfMonth(i.next_due_date);
    for (let n = 0, d = i.next_due_date; d && d <= end; d = step(i.next_due_date, i.cadence, ++n, day)) {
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
  const items = (await listRecurring()).filter((i) => i.state === "active" && i.item_type !== "income");
  const paid = items.filter((i) => i.last_paid_date && i.last_paid_date >= start);
  const due = items.filter((i) => !paid.includes(i) && i.next_due_date?.slice(0, 7) === today.slice(0, 7));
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

async function countedRows(): Promise<CountedTxn[]> {
  // Detection always reads the full ledger. Daily sync may only push the last 45 days.
  return sql<CountedTxn>(
    `select t.transaction_id, t.account_id, coalesce(p.nickname, a.account_name) as account_name, t.txn_date, t.merchant, t.merchant_raw,
       t.amount, t.status, t.excluded, coalesce(p.include_in_net_worth, true) as include_in_net_worth,
       t.category_id, c.name as category_name, c.kind as category_kind
     from transactions t
     left join accounts a on a.account_id = t.account_id
     left join account_profiles p on p.account_id = t.account_id
     left join categories c on c.category_id = t.category_id
     order by t.txn_date`,
  );
}

let syncing: Promise<void> | null = null;

/** Save detected series as tracked items, unless Jack ignored that series. */
export async function syncDetected() {
  if (syncing) return syncing;
  syncing = syncDetectedNow().finally(() => { syncing = null; });
  return syncing;
}

async function syncDetectedNow() {
  const today = await getToday();
  const series = detectSeries(await countedRows(), today);
  const existing = await sql<{ recurring_id: string; series_key: string | null; merchant_match: string | null; name: string; ignored: boolean; status: string }>(
    "select recurring_id, series_key, merchant_match, name, ignored, status from recurring_items",
  );
  const keep = new Set(series.map((s) => s.series_key));
  for (const item of series) {
    const hit = existing.find((r) => r.series_key === item.series_key)
      ?? existing.find((r) => {
        const match = (r.merchant_match || r.name).toLowerCase();
        return match.length >= 3 && (item.merchant_match.includes(match) || match.includes(item.merchant_match));
      });
    if (hit?.ignored || hit?.status === "canceled") {
      if (hit.series_key !== item.series_key) {
        await sql("update recurring_items set series_key = $2 where recurring_id = $1", [hit.recurring_id, item.series_key]);
        hit.series_key = item.series_key;
      }
      keep.add(item.series_key);
      continue;
    }
    const id = hit?.recurring_id ?? newId("rec");
    if (hit) {
      await sql(
        `update recurring_items set amount = $2, cadence = $3, next_due_date = $4, times_seen = $5, first_seen = $6,
           series_key = $7, account_id = coalesce(account_id, $8), detected = true, item_type = $9
         where recurring_id = $1 and not ignored`,
        [id, item.amount, item.cadence, item.next_due_date, item.times_seen, item.first_seen, item.series_key, item.account_id, item.item_type],
      );
      hit.series_key = item.series_key;
    } else {
      await sql(
        `insert into recurring_items (recurring_id, name, item_type, merchant_match, category_id, account_id, amount, cadence,
           next_due_date, status, series_key, detected, times_seen, first_seen)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,true,$11,$12)
         on conflict (recurring_id) do nothing`,
        [id, item.name, item.item_type, item.merchant_match, item.category_id, item.account_id, item.amount, item.cadence,
          item.next_due_date, item.series_key, item.times_seen, item.first_seen],
      );
      existing.push({ recurring_id: id, series_key: item.series_key, merchant_match: item.merchant_match, name: item.name, ignored: false, status: "active" });
    }
    if (item.transaction_ids.length) {
      await sql(
        "update transactions set recurring_id = $1 where transaction_id = any($2::varchar[]) and recurring_id is null",
        [id, item.transaction_ids],
      );
    }
  }
  const stale = existing.filter((r) => r.series_key && !keep.has(r.series_key) && !r.ignored && r.status !== "canceled");
  for (const row of stale) {
    await sql("update transactions set recurring_id = null where recurring_id = $1", [row.recurring_id]);
    await sql("delete from recurring_items where recurring_id = $1 and detected and series_key = $2", [row.recurring_id, row.series_key]);
  }
  const { syncReimbursements } = await import("./reimbursements");
  await syncReimbursements();
}

export async function listRecurrings(status: "active" | "stopped" | "all" = "active") {
  const { applyReimbursementDefaults } = await import("./reimbursements");
  await applyReimbursementDefaults();
  const items = (await listRecurring()).filter((i) => i.state !== "ignored");
  const shown = status === "all" ? items : items.filter((i) => i.state === status);
  const active = items.filter((i) => i.state === "active");
  const total = (types: RecurringItem["item_type"][], f: (i: RecurringItem) => number) =>
    round2(active.filter((i) => types.includes(i.item_type)).reduce((s, i) => s + f(i), 0));
  return {
    status,
    items: shown,
    totals: {
      monthly: total(["bill", "subscription"], (i) => i.monthly_amount),
      annual: total(["bill", "subscription"], (i) => i.annual_amount),
      subscriptions_monthly: total(["subscription"], (i) => i.monthly_amount),
      income_monthly: total(["income"], (i) => i.monthly_amount),
      active: active.length,
      stopped: items.filter((i) => i.state === "stopped").length,
    },
    upcoming: upcomingFrom(active, 30),
  };
}

export async function patchRecurring(id: string, input: {
  action?: "track" | "ignore";
  name?: string;
  reimbursable?: boolean;
  reimburser?: string | null;
  unused?: boolean;
}) {
  const item = (await listRecurring()).find((r) => r.recurring_id === id);
  if (!item) throw notFound("Recurring item");
  if (input.action === "ignore") {
    await sql("update recurring_items set ignored = true, status = 'canceled' where recurring_id = $1", [id]);
    await sql("update transactions set recurring_id = null where recurring_id = $1", [id]);
  } else if (input.action === "track") {
    await sql("update recurring_items set ignored = false, status = 'active' where recurring_id = $1", [id]);
  }
  if (input.name?.trim()) await sql("update recurring_items set name = $2 where recurring_id = $1", [id, input.name.trim()]);
  if (input.reimbursable !== undefined || input.reimburser !== undefined) {
    await sql(
      `update recurring_items set reimbursable = coalesce($2, reimbursable), reimburser = coalesce($3, reimburser),
         reimbursable_locked = true where recurring_id = $1`,
      [id, input.reimbursable ?? null, input.reimburser ?? null],
    );
  }
  if (input.unused !== undefined) await sql("update recurring_items set unused = $2 where recurring_id = $1", [id, input.unused]);
  return (await listRecurring()).find((r) => r.recurring_id === id);
}

/** Stored series that were detected and are still waiting, read without rescanning transactions. */
export async function detectRecurring(): Promise<RecurringSuggestion[]> {
  return [];
}

/** Rerun deterministic detection and save the series. */
export async function detectAndSave() {
  await syncDetected();
  return listRecurrings("all");
}

export type { DetectedSeries };
