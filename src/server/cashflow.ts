import { addDays, addMonths, diffDays, monthEnd, monthsBetween, monthStart } from "@/lib/dates";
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

/** Income and spending for one period. Transfers and excluded transactions never count. */
export async function flowBetween(from: string, to: string) {
  const [r] = await sql<{ income: number; spending: number }>(
    `select coalesce(sum(amount) filter (where line_kind = 'income'), 0) as income,
       coalesce(-sum(amount) filter (where line_kind = 'expense'), 0) as spending
     from transaction_lines where not excluded and txn_date between $1 and $2`,
    [from, to],
  );
  return flow(r.income, r.spending);
}

export async function monthlyCashFlow(months = 12): Promise<MonthFlow[]> {
  const today = await getToday();
  const from = addMonths(monthStart(today), -(months - 1));
  const rows = await sql<{ month: string; income: number; spending: number }>(
    `select date_trunc('month', txn_date)::date as month,
       coalesce(sum(amount) filter (where line_kind = 'income'), 0) as income,
       coalesce(-sum(amount) filter (where line_kind = 'expense'), 0) as spending
     from transaction_lines where not excluded and txn_date between $1 and $2 group by 1 order by 1`,
    [from, today],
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
export async function spendingByCategory(from: string, to: string, prior?: { from: string; to: string }) {
  const previous = prior ?? periodBefore(from, to);
  const rows = await sql<CategorySpend>(
    `select l.category_id, coalesce(c.name, 'Uncategorized') as name, coalesce(c.group_name, 'Other') as group_name,
       coalesce(c.icon, 'circle-help') as icon, coalesce(c.color, '#8b95a7') as color,
       coalesce(-sum(l.amount) filter (where l.txn_date between $1 and $2), 0) as spent,
       coalesce(-sum(l.amount) filter (where l.txn_date between $3 and $4), 0) as previous,
       count(distinct l.transaction_id) filter (where l.txn_date between $1 and $2) as transactions
     from transaction_lines l left join categories c on c.category_id = l.category_id
     where l.line_kind = 'expense' and not l.excluded
       and (l.txn_date between $1 and $2 or l.txn_date between $3 and $4)
     group by 1, 2, 3, 4, 5 order by spent desc`,
    [from, to, previous.from, previous.to],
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

export async function topMerchants(from: string, to: string, opts: { category_id?: string; limit?: number } = {}) {
  return sql<{ merchant: string; spent: number; transactions: number }>(
    `select merchant, -sum(amount) as spent, count(distinct transaction_id) as transactions from transaction_lines
     where line_kind = 'expense' and not excluded and txn_date between $1 and $2
       and ($3::text is null or category_id = $3)
     group by merchant having sum(amount) < 0 order by spent desc limit $4`,
    [from, to, opts.category_id ?? null, opts.limit ?? 10],
  );
}
