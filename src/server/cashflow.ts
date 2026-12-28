import { addDays, addMonths, dayOfMonth, daysInMonth, diffDays, monthEnd, monthsBetween, monthStart } from "@/lib/dates";
import { sql } from "./db";
import { getToday, round2 } from "./settings";

export type MonthFlow = { month: string; income: number; spending: number; net: number; savings_rate: number | null };
export type CategorySpend = {
  category_id: string | null;
  name: string;
  group_name: string;
  icon: string;
  color: string;
  spent: number;
  previous: number;
  transactions: number;
  share: number;
};

const flow = (income: number, spending: number) => ({
  income: round2(income),
  spending: round2(spending),
  net: round2(income - spending),
  savings_rate: income > 0 ? (income - spending) / income : null,
});

/** Income and spending for one period. Transfers never count. Excluded transactions count only when asked. */
export async function flowBetween(from: string, to: string, includeExcluded = false) {
  const [r] = await sql<{ income: number; spending: number; excluded_spending: number }>(
    `select coalesce(sum(amount) filter (where line_kind = 'income' and (not excluded or $3)), 0) as income,
       coalesce(-sum(amount) filter (where line_kind = 'expense' and (not excluded or $3)), 0) as spending,
       coalesce(-sum(amount) filter (where line_kind = 'expense' and excluded), 0) as excluded_spending
     from transaction_lines where txn_date between $1 and $2`,
    [from, to, includeExcluded],
  );
  return { ...flow(r.income, r.spending), excluded_spending: round2(r.excluded_spending) };
}

/**
 * Cumulative spending through the month, leaving out charges already tied to a recurring item.
 * The guide is an even pace toward the month's budget, or toward last month's spending when there is no budget.
 */
export async function spendingPace(budget: number) {
  const today = await getToday();
  const start = monthStart(today);
  const rows = await sql<{ day: string; spent: number }>(
    `select txn_date as day, coalesce(-sum(amount), 0) as spent from transaction_lines
     where line_kind = 'expense' and not excluded and recurring_id is null and txn_date between $1 and $2
     group by 1`,
    [start, today],
  );
  const byDay = new Map(rows.map((r) => [String(r.day).slice(0, 10), r.spent]));
  const days = daysInMonth(today);
  const points: { date: string; spent: number }[] = [];
  let spent = 0;
  for (let date = start; date <= today; date = addDays(date, 1)) {
    spent = round2(spent + (byDay.get(date) ?? 0));
    points.push({ date, spent });
  }
  const target = budget > 0 ? budget : 0;
  const guide = Array.from({ length: days }, (_, i) => ({
    date: addDays(start, i),
    spent: round2(target * ((i + 1) / days)),
  }));
  return { month: start.slice(0, 7), day: dayOfMonth(today), days_in_month: days, spent, target, points, guide };
}

export async function monthlyCashFlow(months = 12, includeExcluded = false): Promise<MonthFlow[]> {
  const today = await getToday();
  const from = addMonths(monthStart(today), -(months - 1));
  const rows = await sql<{ month: string; income: number; spending: number }>(
    `select date_trunc('month', txn_date)::date as month,
       coalesce(sum(amount) filter (where line_kind = 'income'), 0) as income,
       coalesce(-sum(amount) filter (where line_kind = 'expense'), 0) as spending
     from transaction_lines where (not excluded or $3) and txn_date between $1 and $2 group by 1 order by 1`,
    [from, today, includeExcluded],
  );
  const found = new Map(rows.map((r) => [r.month, r]));
  const first = rows[0]?.month ?? monthStart(today);
  return monthsBetween(first, today).map((m) => ({
    month: m.slice(0, 7),
    ...flow(found.get(m)?.income ?? 0, found.get(m)?.spending ?? 0),
  }));
}

/**
 * What to compare a period with. A month, whole or so far, goes against the same days of
 * the month before, since rent and other bills land on fixed dates. Anything else goes
 * against the same number of days just before it.
 */
function periodBefore(from: string, to: string) {
  if (from === monthStart(from) && to <= monthEnd(from)) {
    const start = addMonths(from, -1);
    return { from: start, to: to === monthEnd(from) ? monthEnd(start) : addMonths(to, -1) };
  }
  return { from: addDays(from, -(diffDays(from, to) + 1)), to: addDays(from, -1) };
}

/** Spending by category, next to the period before. */
export async function spendingByCategory(from: string, to: string, prior?: { from: string; to: string }, includeExcluded = false) {
  const previous = prior ?? periodBefore(from, to);
  const rows = await sql<CategorySpend>(
    `select l.category_id, coalesce(c.name, 'Uncategorized') as name, coalesce(c.group_name, 'Other') as group_name,
       coalesce(c.icon, 'circle-help') as icon, coalesce(c.color, '#8b95a7') as color,
       coalesce(-sum(l.amount) filter (where l.txn_date between $1 and $2), 0) as spent,
       coalesce(-sum(l.amount) filter (where l.txn_date between $3 and $4), 0) as previous,
       count(distinct l.transaction_id) filter (where l.txn_date between $1 and $2) as transactions
     from transaction_lines l left join categories c on c.category_id = l.category_id
     where l.line_kind = 'expense' and (not l.excluded or $5)
       and (l.txn_date between $1 and $2 or l.txn_date between $3 and $4)
     group by 1, 2, 3, 4, 5 order by spent desc`,
    [from, to, previous.from, previous.to, includeExcluded],
  );
  const total = round2(rows.reduce((s, r) => s + r.spent, 0));
  return {
    from,
    to,
    previous,
    total,
    previous_total: round2(rows.reduce((s, r) => s + r.previous, 0)),
    categories: rows.map((r) => ({ ...r, share: total > 0 ? r.spent / total : 0 })),
  };
}

export async function topMerchants(from: string, to: string, opts: { category_id?: string; limit?: number; include_excluded?: boolean } = {}) {
  return sql<{ merchant: string; spent: number; transactions: number }>(
    `select merchant, -sum(amount) as spent, count(distinct transaction_id) as transactions from transaction_lines
     where line_kind = 'expense' and (not excluded or $5) and txn_date between $1 and $2
       and ($3::text is null or category_id = $3)
     group by merchant having sum(amount) < 0 order by spent desc limit $4`,
    [from, to, opts.category_id ?? null, opts.limit ?? 10, opts.include_excluded ?? false],
  );
}
