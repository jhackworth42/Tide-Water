import { addMonths, dayOfMonth, daysInMonth, monthEnd, monthsBetween, monthStart } from "@/lib/dates";
import { groupBy } from "@/lib/group";
import { getCategory, listCategories, type Category } from "./categories";
import { sql, withTx, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

type BudgetRow = { budget_id: string; category_id: string; month: string; amount: number | null; rollover: boolean };

export type BudgetLine = {
  category_id: string;
  name: string;
  group_name: string;
  icon: string;
  color: string;
  is_fixed: boolean;
  budget: number;
  rollover: boolean;
  /** Carried in from earlier months: positive is unspent money, negative is overspending. */
  carried: number;
  available: number;
  spent: number;
  remaining: number;
  progress: number;
};

/** The budget in force for a month is the latest row at or before it. */
function rowFor(rows: BudgetRow[], month: string): BudgetRow | undefined {
  let found: BudgetRow | undefined;
  for (const r of rows) if (r.month <= month) found = r;
  return found?.amount == null ? undefined : found;
}

async function monthlySpend(from: string, to: string) {
  const rows = await sql<{ category_id: string | null; month: string; spent: number }>(
    `select category_id, date_trunc('month', txn_date)::date as month, -sum(amount) as spent
     from transaction_lines where line_kind = 'expense' and not excluded and txn_date between $1 and $2
     group by 1, 2`,
    [from, to],
  );
  return new Map(rows.map((r) => [`${r.category_id ?? "none"}|${r.month}`, r.spent]));
}

function line(c: Category, row: BudgetRow | undefined, carried: number, spent: number): BudgetLine {
  const budget = row?.amount ?? 0;
  const available = round2(budget + carried);
  return {
    category_id: c.category_id, name: c.name, group_name: c.group_name, icon: c.icon, color: c.color,
    is_fixed: c.is_fixed, budget, rollover: row?.rollover ?? false, carried: round2(carried), available,
    spent: round2(spent), remaining: round2(available - spent),
    progress: available > 0 ? spent / available : spent > 0 ? 1 : 0,
  };
}

const MAX_CARRY_MONTHS = 24;

export async function getBudgetStatus(monthInput?: string) {
  const today = await getToday();
  const month = monthStart(monthInput ?? today);
  const [categories, rows] = await Promise.all([
    listCategories(),
    sql<BudgetRow>(
      "select budget_id, category_id, month, amount, rollover from budgets where month <= $1 order by category_id, month",
      [month],
    ),
  ]);
  const byCategory = groupBy(rows, (r) => r.category_id);
  const earliest = rows.reduce((m, r) => (r.month < m ? r.month : m), month);
  const floor = addMonths(month, -MAX_CARRY_MONTHS);
  const from = earliest < floor ? floor : earliest;
  const spend = await monthlySpend(from, monthEnd(month));

  const budgeted: BudgetLine[] = [];
  const unbudgeted: BudgetLine[] = [];
  for (const c of categories) {
    const own = byCategory.get(c.category_id) ?? [];
    const row = rowFor(own, month);
    const spent = spend.get(`${c.category_id}|${month}`) ?? 0;
    if (c.kind !== "expense") continue;
    if (!row) {
      if (spent !== 0) unbudgeted.push(line(c, undefined, 0, spent));
      continue;
    }
    let carried = 0;
    for (const m of monthsBetween(from, addMonths(month, -1))) {
      const r = rowFor(own, m);
      carried = r?.rollover ? carried + (r.amount ?? 0) - (spend.get(`${c.category_id}|${m}`) ?? 0) : 0;
    }
    budgeted.push(line(c, row, row.rollover ? carried : 0, spent));
  }
  const uncategorized = spend.get(`none|${month}`) ?? 0;
  if (uncategorized !== 0) {
    unbudgeted.push(
      line(
        { category_id: "none", name: "Uncategorized", group_name: "Other", icon: "circle-help", color: "#8b95a7",
          is_fixed: false, kind: "expense", archived: false, sort: 999 },
        undefined, 0, uncategorized,
      ),
    );
  }

  const sum = (list: BudgetLine[], f: (l: BudgetLine) => number) => round2(list.reduce((s, l) => s + f(l), 0));
  const flexible = budgeted.filter((l) => !l.is_fixed);
  const fixed = budgeted.filter((l) => l.is_fixed);
  const isCurrent = month === monthStart(today);
  const elapsed = month > today ? 0 : isCurrent ? dayOfMonth(today) / daysInMonth(today) : 1;
  const total_budget = sum(budgeted, (l) => l.available);
  const spent_budgeted = sum(budgeted, (l) => l.spent);
  const total_spent = round2(spent_budgeted + sum(unbudgeted, (l) => l.spent));
  // Fixed bills land on their own dates, so only flexible money is paced by the day of
  // the month. A fixed bill counts toward the pace once it posts.
  const expected_to_date = round2(
    sum(flexible, (l) => l.available) * elapsed +
      (elapsed === 1 ? sum(fixed, (l) => l.available) : sum(fixed, (l) => Math.min(l.spent, l.available))),
  );
  return {
    month: month.slice(0, 7),
    is_current: isCurrent,
    day: isCurrent ? dayOfMonth(today) : null,
    days_in_month: daysInMonth(month),
    total_budget,
    total_spent,
    spent_budgeted,
    spent_unbudgeted: round2(total_spent - spent_budgeted),
    remaining: round2(total_budget - total_spent),
    expected_to_date,
    /** Positive means under pace. */
    pace_difference: round2(expected_to_date - total_spent),
    budgeted: budgeted.sort((a, b) => b.available - a.available),
    unbudgeted: unbudgeted.sort((a, b) => b.spent - a.spent),
  };
}

async function upsert(q: Query, category: string, month: string, amount: number | null, rollover: boolean) {
  await q(
    `insert into budgets (budget_id, category_id, month, amount, rollover) values ($1, $2, $3, $4, $5)
     on conflict (category_id, month) do update set amount = excluded.amount, rollover = excluded.rollover, is_sample = false`,
    [newId("bud"), category, month, amount, rollover],
  );
}

/**
 * Sets a category's budget from a month onward, or for that month only. A null amount
 * removes the budget from then on.
 */
export async function setBudget(input: {
  category_id: string;
  month?: string;
  amount: number | null;
  rollover?: boolean;
  scope?: "forward" | "month";
}) {
  const category = await getCategory(input.category_id);
  if (category.kind !== "expense") throw badRequest("Only spending categories can have a budget");
  const month = monthStart(input.month ?? (await getToday()));
  const rows = await sql<BudgetRow>(
    "select budget_id, category_id, month, amount, rollover from budgets where category_id = $1 order by month",
    [input.category_id],
  );
  const current = rowFor(rows, month);
  const rollover = input.rollover ?? current?.rollover ?? false;
  await withTx(async (q) => {
    if (input.scope === "month") {
      const next = addMonths(month, 1);
      if (!rows.some((r) => r.month === next)) {
        await upsert(q, input.category_id, next, current?.amount ?? null, current?.rollover ?? false);
      }
    } else {
      await q("delete from budgets where category_id = $1 and month > $2", [input.category_id, month]);
    }
    await upsert(q, input.category_id, month, input.amount, rollover);
  });
  return getBudgetStatus(month);
}

/** Average monthly spend over the last three full months, for categories with no budget yet. */
export async function suggestBudgets() {
  const today = await getToday();
  const month = monthStart(today);
  const from = addMonths(month, -3);
  const to = addMonths(month, -1);
  const rows = await sql<{ category_id: string; spent: number }>(
    `select category_id, -sum(amount) / 3 as spent from transaction_lines
     where line_kind = 'expense' and not excluded and category_id is not null and txn_date >= $1 and txn_date < $2
     group by category_id having sum(amount) < 0`,
    [from, month],
  );
  const status = await getBudgetStatus(month);
  const taken = new Set(status.budgeted.map((l) => l.category_id));
  const categories = await listCategories();
  return {
    items: rows
      .filter((r) => !taken.has(r.category_id))
      .map((r) => {
        const c = categories.find((x) => x.category_id === r.category_id);
        return { category_id: r.category_id, name: c?.name ?? r.category_id, suggested: round2(r.spent), icon: c?.icon ?? "circle", color: c?.color ?? "#8b95a7" };
      })
      .sort((a, b) => b.suggested - a.suggested),
    from: to,
  };
}

export async function deleteBudget(categoryId: string, month?: string) {
  const [row] = await sql("select 1 from budgets where category_id = $1 limit 1", [categoryId]);
  if (!row) throw notFound("Budget");
  return setBudget({ category_id: categoryId, month, amount: null });
}
