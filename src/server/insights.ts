import { addDays, addMonths, dayOfMonth, formatShort, monthEnd, monthStart } from "@/lib/dates";
import { money, money0, percent } from "@/lib/format";
import { listAccounts } from "./accounts";
import { getBudgetStatus } from "./budgets";
import { flowBetween, monthlyCashFlow, spendingByCategory, topMerchants } from "./cashflow";
import { listCardCredits } from "./credits";
import { sql } from "./db";
import { detectRecurring, listRecurring } from "./recurring";
import { getToday, round2 } from "./settings";

export type Insight = {
  id: string;
  kind: "spending" | "subscription" | "credit" | "savings" | "budget" | "card" | "activity";
  tone: "good" | "bad" | "warn" | "info";
  title: string;
  detail: string;
  /** Dollars at stake, for ranking. */
  impact: number;
  href: string;
};

/** Checks run fresh against the database each time; nothing here calls a language model. */
export async function getInsights() {
  const today = await getToday();
  const start = monthStart(today);
  const day = dayOfMonth(today);
  const lastStart = addMonths(start, -1);
  const lastEnd = monthEnd(lastStart);
  const [recent, months, credits, recurring, accounts, budget, unusual, duplicates, suggestions, merchants, lastFlow] =
    await Promise.all([
      paceVersusAverage(today),
      monthlyCashFlow(6),
      listCardCredits(),
      listRecurring("active"),
      listAccounts(),
      getBudgetStatus(),
      unusualTransactions(today),
      duplicateCharges(today),
      detectRecurring(),
      topMerchants(addDays(today, -30), today, { limit: 6 }),
      flowBetween(lastStart, lastEnd),
    ]);
  const spending = await spendingByCategory(addDays(today, -30), today);
  const out: Insight[] = [];

  for (const c of recent) {
    const up = c.spent - c.average;
    if (Math.abs(up) < 60 || Math.abs(up) < c.average * 0.35) continue;
    out.push({
      id: `pace-${c.category_id}`, kind: "spending", tone: up > 0 ? "warn" : "good", impact: Math.abs(up),
      title: up > 0 ? `${c.name} is running high` : `${c.name} is down`,
      detail: `${money0(c.spent)} by day ${day}, against ${money0(c.average)} by the same day over the last three months.`,
      href: `/transactions?category_id=${c.category_id}&from=${start}&to=${today}`,
    });
  }
  for (const t of unusual) {
    out.push({
      id: `unusual-${t.transaction_id}`, kind: "activity", tone: "warn", impact: Math.abs(t.amount) - t.typical,
      title: `Unusually large charge at ${t.merchant}`,
      detail: `${money(Math.abs(t.amount))} on ${formatShort(t.txn_date)}. This merchant is usually around ${money(t.typical)}.`,
      href: `/transactions?search=${encodeURIComponent(t.merchant)}`,
    });
  }
  for (const d of duplicates) {
    out.push({
      id: `duplicate-${d.first_id}`, kind: "activity", tone: "bad", impact: d.amount,
      title: `Possible double charge from ${d.merchant}`,
      detail: `Two charges of ${money(d.amount)} within two days, the latest on ${formatShort(d.txn_date)}.`,
      href: `/transactions?search=${encodeURIComponent(d.merchant)}`,
    });
  }
  const creep = recurring.filter(
    (r) => r.item_type === "subscription" && r.previous_amount && r.last_paid_amount && r.last_paid_amount > r.previous_amount + 0.5,
  );
  for (const r of creep) {
    const more = r.last_paid_amount! - r.previous_amount!;
    out.push({
      id: `creep-${r.recurring_id}`, kind: "subscription", tone: "warn", impact: more * 12,
      title: `${r.name} went up`,
      detail: `Now ${money(r.last_paid_amount)}, up from ${money(r.previous_amount)}. That is ${money0(r.annual_amount * (more / r.last_paid_amount!))} more a year.`,
      href: "/recurring",
    });
  }
  const subs = recurring.filter((r) => r.item_type === "subscription");
  if (subs.length > 0) {
    out.push({
      id: "subscriptions-total", kind: "subscription", tone: "info", impact: 40,
      title: `${subs.length} active subscriptions`,
      detail: `They cost ${money0(subs.reduce((s, r) => s + r.monthly_amount, 0))} a month, or ${money0(subs.reduce((s, r) => s + r.annual_amount, 0))} a year.`,
      href: "/recurring",
    });
  }
  if (suggestions.length > 0) {
    out.push({
      id: "untracked", kind: "subscription", tone: "info", impact: suggestions.reduce((s, r) => s + r.amount, 0),
      title: `${suggestions.length} repeating ${suggestions.length === 1 ? "charge is" : "charges are"} not tracked`,
      detail: `${suggestions.slice(0, 3).map((s) => s.name).join(", ")} ${suggestions.length === 1 ? "looks" : "look"} recurring. Add them to see upcoming dates.`,
      href: "/recurring",
    });
  }
  const expiring = credits.filter((c) => c.status === "available" && c.days_left <= 45);
  for (const c of expiring) {
    out.push({
      id: `credit-${c.credit_id}`, kind: "credit", tone: c.days_left <= 14 ? "bad" : "warn", impact: c.remaining,
      title: `${money(c.remaining)} ${c.name} expires ${c.days_left === 0 ? "today" : `in ${c.days_left} ${c.days_left === 1 ? "day" : "days"}`}`,
      detail: `${c.account_name ?? "Card"}: ${money(c.amount_used)} of ${money(c.amount_total)} used. Resets after ${formatShort(c.expires_on)}.`,
      href: "/cards",
    });
  }
  for (const a of accounts) {
    if (a.utilization != null && a.utilization > 0.3) {
      out.push({
        id: `utilization-${a.account_id}`, kind: "card", tone: a.utilization > 0.5 ? "bad" : "warn",
        impact: a.balance - (a.credit_limit ?? 0) * 0.3,
        title: `${a.name} is at ${percent(a.utilization, 0)} of its limit`,
        detail: `Paying ${money0(a.balance - (a.credit_limit ?? 0) * 0.3)} brings it under 30%, the level credit scores tend to reward.`,
        href: `/accounts/${encodeURIComponent(a.account_id)}`,
      });
    }
  }
  for (const l of budget.budgeted) {
    if (l.spent > l.available && l.available > 0) {
      out.push({
        id: `budget-${l.category_id}`, kind: "budget", tone: "bad", impact: l.spent - l.available,
        title: `${l.name} is over budget`,
        detail: `${money0(l.spent)} spent of ${money0(l.available)} this month.`,
        href: "/budgets",
      });
    }
  }
  const full = months.filter((m) => m.month < today.slice(0, 7) && m.savings_rate != null);
  const averageRate = full.length ? full.reduce((s, m) => s + m.savings_rate!, 0) / full.length : null;
  if (lastFlow.savings_rate != null && averageRate != null) {
    const better = lastFlow.savings_rate >= averageRate;
    out.push({
      id: "savings-rate", kind: "savings", tone: better ? "good" : "warn", impact: Math.abs(lastFlow.net),
      title: `You saved ${percent(lastFlow.savings_rate, 0)} of last month's income`,
      detail: `${money0(lastFlow.net)} kept from ${money0(lastFlow.income)}. Your ${full.length}-month average is ${percent(averageRate, 0)}.`,
      href: "/cash-flow",
    });
  }
  const weight = { bad: 3, warn: 2, good: 1, info: 0 };
  return {
    as_of: today,
    insights: out.sort((a, b) => weight[b.tone] - weight[a.tone] || b.impact - a.impact),
    summary: {
      savings_rate: lastFlow.savings_rate,
      average_savings_rate: averageRate,
      unused_credits: round2(credits.filter((c) => c.status === "available").reduce((s, c) => s + c.remaining, 0)),
      subscriptions_monthly: round2(subs.reduce((s, r) => s + r.monthly_amount, 0)),
      last_30_days_spending: spending.total,
      previous_30_days_spending: spending.previous_total,
    },
    top_categories: spending.categories.slice(0, 6),
    top_merchants: merchants,
    savings_history: months,
  };
}

/** This month so far, next to the average for the same days of the three months before. */
async function paceVersusAverage(today: string) {
  const start = monthStart(today);
  return sql<{ category_id: string; name: string; spent: number; average: number }>(
    `select c.category_id, c.name,
       coalesce(-sum(l.amount) filter (where l.txn_date >= $1::date), 0) as spent,
       coalesce(-sum(l.amount) filter (where l.txn_date < $1::date), 0) / 3 as average
     from transaction_lines l join categories c on c.category_id = l.category_id
     where l.line_kind = 'expense' and not l.excluded and not c.is_fixed and l.txn_date between $2::date and $3::date
       and extract(day from l.txn_date) <= $4::int
     group by 1, 2`,
    [start, addMonths(start, -3), today, dayOfMonth(today)],
  );
}

async function unusualTransactions(today: string) {
  return sql<{ transaction_id: string; merchant: string; txn_date: string; amount: number; typical: number }>(
    `with typical as (
       select merchant, percentile_cont(0.5) within group (order by -amount) as typical, count(*) as n
       from transactions where amount < 0 and txn_date >= $1::date group by merchant having count(*) >= 5)
     select t.transaction_id, t.merchant, t.txn_date, t.amount, y.typical::numeric(14, 2) as typical
     from transactions t join typical y using (merchant) left join categories c on c.category_id = t.category_id
     where t.txn_date >= $2::date and t.amount < 0 and not t.excluded and coalesce(c.kind, 'expense') = 'expense'
       and -t.amount > y.typical * 2.5 and -t.amount - y.typical > 50
     order by t.amount limit 4`,
    [addDays(today, -365), addDays(today, -30)],
  );
}

async function duplicateCharges(today: string) {
  return sql<{ first_id: string; merchant: string; amount: number; txn_date: string }>(
    `select distinct on (a.merchant) a.transaction_id as first_id, a.merchant, -a.amount as amount, b.txn_date
     from transactions a join transactions b on b.merchant = a.merchant and b.account_id = a.account_id
       and b.amount = a.amount and b.transaction_id > a.transaction_id and abs(b.txn_date - a.txn_date) <= 2
     left join categories c on c.category_id = a.category_id
     where a.amount < -20 and a.txn_date >= $1::date and coalesce(c.kind, 'expense') = 'expense'
       and not a.excluded and not b.excluded
     order by a.merchant, a.txn_date desc limit 4`,
    [addDays(today, -30)],
  );
}
