import { addMonths, monthStart, type Range } from "@/lib/dates";
import { getBudgetStatus } from "./budgets";
import { flowBetween, spendingPace } from "./cashflow";
import { listCardCredits } from "./credits";
import { getPortfolio } from "./investments";
import { getNetWorth } from "./networth";
import { listRecurring, upcomingFrom } from "./recurring";
import { getToday } from "./settings";
import { listTransactions } from "./transactions";

export async function getOverview(range: Range) {
  const today = await getToday();
  const [net_worth, cash_flow, budget, recurring, review, portfolio, credits] = await Promise.all([
    getNetWorth(range),
    flowBetween(monthStart(today), today),
    getBudgetStatus(),
    listRecurring("active"),
    listTransactions({ reviewed: false, limit: 6 }),
    getPortfolio("1M"),
    listCardCredits(),
  ]);
  const previousStart = addMonths(monthStart(today), -1);
  const [previous, pace] = await Promise.all([
    flowBetween(previousStart, addMonths(today, -1)),
    spendingPace(budget.total_budget).then((pace) => ({ ...pace, guide: pace.guide.slice(0, pace.points.length) })),
  ]);
  return {
    as_of: today,
    net_worth,
    cash_flow,
    previous_cash_flow: previous,
    spending: pace,
    free_to_spend: budget.total_budget > 0 ? budget.remaining : null,
    budget: { ...budget, budgeted: [...budget.budgeted].filter((l) => !l.is_fixed).sort((a, b) => b.progress - a.progress).slice(0, 3) },
    upcoming: upcomingFrom(recurring, 21).filter((u) => u.item_type !== "income").slice(0, 6),
    review,
    investments: {
      total_value: portfolio.total_value,
      unrealized_gain: portfolio.unrealized_gain,
      unrealized_gain_pct: portfolio.unrealized_gain_pct,
      change_30d: portfolio.range_change,
      change_30d_pct: portfolio.range_change_pct,
      allocation: portfolio.allocation.by_class,
    },
    credits: credits.filter((c) => c.status === "available").slice(0, 3),
  };
}
