import { diffDays, monthStart } from "@/lib/dates";
import { sql } from "./db";
import { notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

export const SAVINGS_TYPES = ["subscription", "yield", "refund", "tax", "spending"] as const;
export type SavingsType = (typeof SAVINGS_TYPES)[number];
export type SavingsStatus = "estimate" | "confirmed";

export const SAVINGS_TYPE_LABEL: Record<SavingsType, string> = {
  subscription: "Subscriptions",
  yield: "Yield",
  refund: "Refunds",
  tax: "Tax",
  spending: "Spending",
};

export type SavingsEntry = {
  entry_id: string;
  date: string;
  action: string;
  annual_value_usd: number;
  one_time_value_usd: number;
  basis: string;
  status: SavingsStatus;
  type: SavingsType;
  category: string | null;
  replaced_by_tidewater: boolean;
};

export type SavingsInput = {
  date: string;
  action: string;
  annual_value_usd?: number;
  one_time_value_usd?: number;
  basis: string;
  status?: SavingsStatus;
  type: SavingsType;
  category?: string | null;
  replaced_by_tidewater?: boolean;
};

const SELECT = `select entry_id, entry_date::text as date, action, annual_value_usd, one_time_value_usd, basis, status, type, category, replaced_by_tidewater
  from grok_savings`;

function yearFraction(from: string, to: string) {
  if (from > to) return 0;
  return Math.min(1, (diffDays(from, to) + 1) / 365);
}

function valueOf(item: Pick<SavingsEntry, "one_time_value_usd" | "annual_value_usd">) {
  return item.one_time_value_usd + item.annual_value_usd;
}

export async function listGrokSavings() {
  const today = await getToday();
  const items = await sql<SavingsEntry>(`${SELECT} order by entry_date, entry_id`);
  const oneTime = round2(items.reduce((sum, item) => sum + item.one_time_value_usd, 0));
  const annual = round2(items.reduce((sum, item) => sum + item.annual_value_usd, 0));
  const month = monthStart(today);
  const year = `${today.slice(0, 4)}-01-01`;
  const monthValue = round2(items.reduce((sum, item) => {
    const once = item.date >= month && item.date <= today ? item.one_time_value_usd : 0;
    const run = item.date <= today ? item.annual_value_usd / 12 : 0;
    return sum + once + run;
  }, 0));
  const ytd = round2(items.reduce((sum, item) => {
    const once = item.date >= year && item.date <= today ? item.one_time_value_usd : 0;
    const start = item.date > year ? item.date : year;
    return sum + once + item.annual_value_usd * yearFraction(start, today);
  }, 0));

  const byDate = new Map<string, number>();
  for (const item of items) byDate.set(item.date, round2((byDate.get(item.date) ?? 0) + valueOf(item)));
  let running = 0;
  const points = [...byDate.entries()].map(([date, value]) => {
    running = round2(running + value);
    return { date, value: running };
  });

  const by_type = SAVINGS_TYPES.map((type) => {
    const rows = items.filter((item) => item.type === type);
    const one_time_total = round2(rows.reduce((sum, item) => sum + item.one_time_value_usd, 0));
    const annual_run_rate = round2(rows.reduce((sum, item) => sum + item.annual_value_usd, 0));
    return { type, label: SAVINGS_TYPE_LABEL[type], one_time_total, annual_run_rate, value: round2(one_time_total + annual_run_rate) };
  }).filter((row) => row.value !== 0);

  const replaced = items.filter((item) => item.type === "subscription" && item.replaced_by_tidewater);
  const replacedOneTime = round2(replaced.reduce((sum, item) => sum + item.one_time_value_usd, 0));
  const replacedAnnual = round2(replaced.reduce((sum, item) => sum + item.annual_value_usd, 0));

  return {
    headline: round2(oneTime + annual),
    one_time_total: oneTime,
    annual_run_rate: annual,
    month_value: monthValue,
    ytd_value: ytd,
    points,
    by_type,
    replaced_apps: {
      one_time_total: replacedOneTime,
      annual_run_rate: replacedAnnual,
      value: round2(replacedOneTime + replacedAnnual),
      items: replaced,
    },
    items,
  };
}

export async function createGrokSavings(input: SavingsInput) {
  const entryId = newId("grok");
  await sql(
    `insert into grok_savings (entry_id, entry_date, action, annual_value_usd, one_time_value_usd, basis, status, type, category, replaced_by_tidewater)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      entryId, input.date, input.action, input.annual_value_usd ?? 0, input.one_time_value_usd ?? 0, input.basis,
      input.status ?? "estimate", input.type, input.category ?? null, input.replaced_by_tidewater ?? false,
    ],
  );
  return getGrokSavings(entryId);
}

export async function updateGrokSavings(entryId: string, input: Partial<SavingsInput>) {
  await getGrokSavings(entryId);
  const fields = {
    entry_date: input.date,
    action: input.action,
    annual_value_usd: input.annual_value_usd,
    one_time_value_usd: input.one_time_value_usd,
    basis: input.basis,
    status: input.status,
    type: input.type,
    category: input.category,
    replaced_by_tidewater: input.replaced_by_tidewater,
  };
  const set = Object.entries(fields).filter(([, value]) => value !== undefined);
  if (set.length) {
    await sql(
      `update grok_savings set ${set.map(([key], i) => `${key} = $${i + 2}`).join(", ")}, updated_at = now() where entry_id = $1`,
      [entryId, ...set.map(([, value]) => value)],
    );
  }
  return getGrokSavings(entryId);
}

async function getGrokSavings(entryId: string) {
  const [row] = await sql<SavingsEntry>(`${SELECT} where entry_id = $1`, [entryId]);
  if (!row) throw notFound("Savings entry");
  return row;
}
