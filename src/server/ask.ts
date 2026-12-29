import { addDays, addMonths, dayOfMonth, formatFull, formatMonth, formatShort, monthEnd, monthStart } from "@/lib/dates";
import { money, money0, percent, quantity, signed0, signedPercent } from "@/lib/format";
import { listAccounts, type Account } from "./accounts";
import { getBudgetStatus } from "./budgets";
import { flowBetween, monthlyCashFlow, spendingByCategory, topMerchants } from "./cashflow";
import { listCategories, type Category } from "./categories";
import { listCardCredits } from "./credits";
import { sql } from "./db";
import { getHoldings, getPortfolio, listCashFlows, listTrades } from "./investments";
import { getNetWorth } from "./networth";
import { getRecurring, listRecurring, upcomingFrom } from "./recurring";
import { getToday, round2 } from "./settings";
import { listTransactions } from "./transactions";

export type AnswerRow = { label: string; value: string; hint?: string; href?: string };
export type Answer = {
  question: string;
  intent: string;
  /** What the parser read from the question, so a wrong reading is easy to spot. */
  understood: { period?: string; category?: string; merchant?: string; account?: string; asset?: string };
  answer: string;
  rows: AnswerRow[];
  chart?: { label: string; value: number }[];
  link?: { label: string; href: string };
};

export const EXAMPLES = [
  "How much did I spend on restaurants last month?",
  "What's my net worth?",
  "Which card credits expire soon?",
  "What bills are due in the next two weeks?",
  "Am I on budget this month?",
  "What are my biggest purchases in the last 90 days?",
  "How are my investments doing?",
  "Compare groceries this month to last month",
];

type Period = { from: string; to: string; label: string; explicit: boolean };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NUMBERS: Record<string, number> = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
};
const count = (s: string) => NUMBERS[s] ?? Number(s);
const NUM = "(\\d{1,3}|a|one|two|three|four|five|six|seven|eight|nine|ten|twelve)";

export function parsePeriod(q: string, today: string): Period {
  const p = (from: string, to: string, label: string): Period => ({ from, to, label, explicit: true });
  const thisMonth = monthStart(today);
  let m: RegExpMatchArray | null;
  if ((m = q.match(/(\d{4}-\d{2}-\d{2})\s*(?:to|and|through|-|until)\s*(\d{4}-\d{2}-\d{2})/))) {
    return p(m[1], m[2], `${formatFull(m[1])} to ${formatFull(m[2])}`);
  }
  if ((m = q.match(new RegExp(`(?:last|past|previous)\\s+${NUM}\\s+(day|week|month|year)s?`)))) {
    const n = count(m[1]);
    const from = m[2] === "day" ? addDays(today, -n + 1) : m[2] === "week" ? addDays(today, -7 * n + 1)
      : addDays(addMonths(today, -n * (m[2] === "year" ? 12 : 1)), 1);
    return p(from, today, `the last ${n} ${m[2]}${n === 1 ? "" : "s"}`);
  }
  if (/\btoday\b/.test(q)) return p(today, today, "today");
  if (/\byesterday\b/.test(q)) return p(addDays(today, -1), addDays(today, -1), "yesterday");
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (/last week/.test(q)) return p(addDays(monday, -7), addDays(monday, -1), "last week");
  if (/this week/.test(q)) return p(monday, today, "this week");
  if (/last month|previous month/.test(q) && !/this month/.test(q)) {
    const s = addMonths(thisMonth, -1);
    return p(s, monthEnd(s), formatMonth(s));
  }
  const quarter = addMonths(thisMonth, -((Number(today.slice(5, 7)) - 1) % 3));
  if (/last quarter/.test(q)) return p(addMonths(quarter, -3), addDays(quarter, -1), "last quarter");
  if (/this quarter/.test(q)) return p(quarter, today, "this quarter");
  const year = Number(today.slice(0, 4));
  if (/last year/.test(q)) return p(`${year - 1}-01-01`, `${year - 1}-12-31`, String(year - 1));
  if (/this year|year to date|\bytd\b|so far this year/.test(q)) return p(`${year}-01-01`, today, `${year} so far`);
  // "may" is also a verb, so it only counts as a month after a preposition or beside a year.
  m = q.match(new RegExp(`(?:\\b(in|during|for|since)\\s+)?\\b(${MONTHS.join("|")})\\b(?:\\s+(20\\d{2}))?`));
  if (m && (m[2] !== "may" || m[1] || m[3])) {
    const month = String(MONTHS.indexOf(m[2]) + 1).padStart(2, "0");
    let start = `${m[3] ?? year}-${month}-01`;
    if (!m[3] && start > today) start = `${year - 1}-${month}-01`;
    if (m[1] === "since") return p(start, today, `since ${formatMonth(start)}`);
    return p(start, monthEnd(start) > today ? today : monthEnd(start), formatMonth(start));
  }
  if ((m = q.match(/\b(20\d{2})\b/))) {
    return p(`${m[1]}-01-01`, `${m[1]}-12-31` > today ? today : `${m[1]}-12-31`, m[1]);
  }
  return { from: thisMonth, to: today, label: "this month", explicit: /this month/.test(q) };
}

const ALIASES: Record<string, string> = {
  "eating out": "restaurants", dining: "restaurants", "dining out": "restaurants", takeout: "restaurants", food: "groceries",
  "ride share": "rideshare", uber: "rideshare", transit: "rideshare", fuel: "gas", gym: "fitness", clothes: "clothing",
  flights: "travel", vacation: "travel", phone: "internet-phone", internet: "internet-phone", mortgage: "rent",
  "car payment": "auto", "car insurance": "auto", donations: "gifts", doctor: "medical", drinks: "bars",
};

const has = (q: string, term: string) =>
  new RegExp(`(^|[^a-z0-9])${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|es)?([^a-z0-9]|$)`).test(q);
const singular = (term: string) => term.replace(/ies$/, "y").replace(/s$/, "");
const move = (n: number) => `${n >= 0 ? "up" : "down"} ${money0(Math.abs(n))}`;

function findCategory(q: string, categories: Category[]) {
  const hit = categories
    .flatMap((c) => [c.name, ...c.name.split(/\s*&\s*/)].map((term) => ({ c, term })))
    .filter(({ term }) => term.length > 2 && (has(q, term) || has(q, singular(term))))
    .sort((a, b) => b.term.length - a.term.length)[0]?.c;
  if (hit) return hit;
  const alias = Object.keys(ALIASES).filter((k) => has(q, k)).sort((a, b) => b.length - a.length)[0];
  return alias ? categories.find((c) => c.category_id === ALIASES[alias]) : undefined;
}

const GENERIC = new Set(["cash", "card", "account", "savings", "checking", "credit", "bank", "loan", "the", "my", "everyday", "individual", "employer"]);

function findAccount(q: string, accounts: Account[]) {
  const scored = accounts.map((a) => {
    if (has(q, a.name)) return { a, score: 10 };
    if (a.last4 && has(q, a.last4)) return { a, score: 8 };
    const words = `${a.name} ${a.institution ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !GENERIC.has(w));
    return { a, score: words.filter((w) => has(q, w)).length * 2 };
  });
  return scored.filter((s) => s.score > 0).sort((x, y) => y.score - x.score)[0]?.a;
}

async function findMerchant(q: string, today: string) {
  const rows = await sql<{ merchant: string }>(
    "select merchant from transactions where txn_date >= $1 group by merchant order by length(merchant) desc",
    [addDays(today, -800)],
  );
  return (
    rows.find((r) => r.merchant.length > 2 && has(q, r.merchant)) ??
    rows.find((r) => {
      const first = r.merchant.toLowerCase().split(/\s+/)[0];
      return first.length > 4 && has(q, first) && !GENERIC.has(first);
    })
  )?.merchant;
}

/** "in March 2026", but "this month" and "since June" without the "in". */
const during = (p: Period) => (/^(this|last|today|yesterday|since)\b/.test(p.label) ? p.label : `in ${p.label}`);
const period = (p: Period) => `from=${p.from}&to=${p.to}`;

/**
 * Answers a plain-English question by matching it to one of the app's own queries.
 * No language model is involved: the numbers always come straight from the database.
 */
export async function ask(question: string): Promise<Answer> {
  const q = ` ${question.toLowerCase().replace(/[?!,]/g, " ").replace(/['’]s\b/g, "").replace(/\s+/g, " ").trim()} `;
  const today = await getToday();
  const [categories, accounts] = await Promise.all([listCategories(), listAccounts()]);
  const p = parsePeriod(q, today);
  const account = findAccount(q, accounts);
  const base = { question, understood: {} as Answer["understood"], rows: [] as AnswerRow[] };
  const reply = (intent: string, answer: string, extra: Partial<Answer> = {}): Answer => ({ ...base, intent, answer, ...extra });

  if (/\b(perks?|benefits?)\b/.test(q) || (/\bcredits?\b/.test(q) && /unused|expir|remaining|left|available|use up|\bcard credits?\b/.test(q) && !/utiliz|limit|balance/.test(q))) {
    const open = (await listCardCredits()).filter((c) => c.status === "available" && (!account || c.account_id === account.account_id));
    const total = round2(open.reduce((s, c) => s + c.remaining, 0));
    return reply(
      "card_credits",
      open.length === 0
        ? "Every card credit you track is used up or expired."
        : `You have ${money0(total)} in unused card credits. The next to expire is ${open[0].name} on ${open[0].account_name}: ${money(open[0].remaining)} by ${formatFull(open[0].expires_on)}.`,
      {
        rows: open.map((c) => ({ label: `${c.name}, ${c.account_name}`, value: money(c.remaining), hint: `Expires ${formatShort(c.expires_on)}` })),
        link: { label: "Open card credits", href: "/cards" },
      },
    );
  }

  if (/utiliz|credit limit|available credit/.test(q)) {
    const cards = accounts.filter((a) => a.kind === "credit" && a.credit_limit);
    const owed = cards.reduce((s, a) => s + a.balance, 0);
    const limit = cards.reduce((s, a) => s + (a.credit_limit ?? 0), 0);
    return reply("credit_utilization", limit === 0 ? "No card has a credit limit saved yet." :
      `You are using ${percent(owed / limit)} of your credit: ${money0(owed)} of ${money0(limit)}, with ${money0(limit - owed)} available.`, {
      rows: cards.sort((a, b) => (b.utilization ?? 0) - (a.utilization ?? 0)).map((a) => ({
        label: a.name, value: percent(a.utilization, 0), hint: `${money0(a.balance)} of ${money0(a.credit_limit)}`, href: `/accounts/${a.account_id}`,
      })),
      link: { label: "Open credit cards", href: "/cards" },
    });
  }

  if (/\b(due|upcoming|coming up)\b/.test(q) || /\bbills?\b/.test(q) && !/spen[dt]/.test(q)) {
    const span = q.match(new RegExp(`${NUM}\\s+(day|week|month)s?`));
    const days = span ? Math.min(365, count(span[1]) * { day: 1, week: 7, month: 30 }[span[2] as "day"]) : /this week/.test(q) ? 7 : 30;
    const list = upcomingFrom(await listRecurring("active"), days).filter((u) => u.item_type !== "income");
    const total = list.reduce((s, u) => s + u.amount, 0);
    return reply("upcoming_bills", list.length === 0 ? `Nothing is due in the next ${days} days.` :
      `${list.length} ${list.length === 1 ? "payment" : "payments"} totaling ${money(total)} in the next ${days} days. First is ${list[0].name}, ${money(list[0].amount)}, on ${formatFull(list[0].date)}.`, {
      rows: list.slice(0, 20).map((u) => ({ label: u.name, value: money(u.amount), hint: formatShort(u.date) })),
      link: { label: "Open recurring", href: "/recurring" },
    });
  }

  if (/subscription|recurring/.test(q)) {
    const { items, totals } = await getRecurring();
    const subs = items.filter((i) => i.status === "active" && i.item_type === "subscription").sort((a, b) => b.monthly_amount - a.monthly_amount);
    return reply("subscriptions", `You have ${subs.length} active subscriptions costing ${money(totals.subscriptions_monthly)} a month, or ${money0(totals.subscriptions_annual)} a year. Bills add ${money0(totals.bills_monthly)} a month.`, {
      rows: subs.map((s) => ({ label: s.name, value: `${money(s.monthly_amount)}/mo`, hint: s.next_due_date ? `Next ${formatShort(s.next_due_date)}` : "No upcoming date" })),
      link: { label: "Open recurring", href: "/recurring" },
    });
  }

  const holdings = /invest|portfolio|holding|stock|shares?|trade|bought|sold|\bbuy\b|\bsell\b|gain|loss|crypto|position|dividend|allocation|\bown\b|worth|doing/.test(q)
    ? await getHoldings() : [];
  const asset = holdings.find((h) => (h.asset.length > 2 && has(q, h.asset)) || (h.asset_name && (has(q, h.asset_name) || (h.asset_name.split(/[\s.]+/)[0].length > 4 && !/^vanguard/i.test(h.asset_name) && has(q, h.asset_name.split(/[\s.]+/)[0])))));

  if (/\btrades?\b|\bbought\b|\bsold\b|\bbuys?\b|\bsells?\b/.test(q) && !/purchase/.test(q) && (asset || /trade|stock|shares|crypto|invest/.test(q) || !(await findMerchant(q, today)))) {
    const range = p.explicit ? p : { from: addDays(today, -89), to: today, label: "the last 90 days", explicit: false };
    const side = /\bsold\b|\bsells?\b/.test(q) ? "sell" : /\bbought\b|\bbuys?\b/.test(q) ? "buy" : undefined;
    const t = await listTrades({ asset: asset?.asset, side, from: range.from, to: range.to, limit: 12 });
    return reply("trades", t.total === 0 ? `No ${side ? `${side} ` : ""}trades${asset ? ` in ${asset.asset}` : ""} for ${range.label}.` :
      `${t.total} ${side ? `${side} ` : ""}${t.total === 1 ? "trade" : "trades"}${asset ? ` in ${asset.asset}` : ""} ${during(range)}: ${money0(t.bought)} bought, ${money0(t.sold)} sold, ${money(t.fees)} in fees. Cash sweeps are left out.`, {
      understood: { period: range.label, asset: asset?.asset },
      rows: t.items.map((x) => ({ label: `${x.side === "sell" ? "Sold" : "Bought"} ${quantity(x.quantity)} ${x.asset}`, value: money(x.notional_usd), hint: x.trade_date ? formatShort(x.trade_date) : undefined })),
      link: { label: "Open trade ledger", href: "/investments?tab=trades" },
    });
  }

  if (/dividend/.test(q)) {
    const range = p.explicit ? p : { from: addDays(today, -364), to: today, label: "the last 12 months", explicit: false };
    const f = await listCashFlows({ flow_type: "dividend", from: range.from, to: range.to, limit: 12 });
    return reply("dividends", `You received ${money(f.by_type.reduce((s, x) => s + x.amount, 0))} in dividends ${during(range)}.`, {
      understood: { period: range.label },
      rows: f.items.map((x) => ({ label: x.account_name ?? "Account", value: money(x.amount), hint: x.flow_date ? formatShort(x.flow_date) : undefined })),
      link: { label: "Open investment cash flows", href: "/investments?tab=cash-flows" },
    });
  }

  if (asset) {
    const all = holdings.filter((h) => h.asset === asset.asset);
    const value = all.reduce((s, h) => s + h.value, 0);
    const cost = all.reduce((s, h) => s + (h.cost_basis ?? 0), 0);
    return reply("holding", `You hold ${quantity(round2(all.reduce((s, h) => s + (h.quantity ?? 0), 0) * 1e4) / 1e4)} ${asset.asset} worth ${money(value)}${cost > 0 ? `, ${value >= cost ? "up" : "down"} ${money0(Math.abs(value - cost))} (${signedPercent((value - cost) / cost)}) on a cost of ${money0(cost)}` : ""}.`, {
      understood: { asset: asset.asset },
      rows: all.map((h) => ({ label: h.account_name ?? "Account", value: money(h.value), hint: `${quantity(h.quantity)} at ${money(h.price)}` })),
      link: { label: "Open holdings", href: "/investments?tab=holdings" },
    });
  }

  if (/invest|portfolio|holding|stocks?\b|allocation|unrealized|\bcrypto\b/.test(q)) {
    const port = await getPortfolio("1M");
    const crypto = /\bcrypto\b/.test(q);
    const list = holdings.filter((h) => !crypto || h.asset_class === "Crypto");
    const byAsset = [...new Set(list.map((h) => h.asset))].map((a) => {
      const own = list.filter((h) => h.asset === a);
      return { asset: a, value: own.reduce((s, h) => s + h.value, 0), gain: own.reduce((s, h) => s + (h.gain ?? 0), 0) };
    });
    const ranked = /gain|best|winner|loss|worst|loser/.test(q)
      ? byAsset.sort((a, b) => (/loss|worst|loser/.test(q) ? a.gain - b.gain : b.gain - a.gain))
      : byAsset.sort((a, b) => b.value - a.value);
    const value = crypto ? list.reduce((s, h) => s + h.value, 0) : port.total_value;
    const gain = crypto ? list.reduce((s, h) => s + (h.gain ?? 0), 0) : port.unrealized_gain;
    return reply("portfolio", `Your ${crypto ? "crypto is" : "investments are"} worth ${money0(value)}, with an unrealized ${gain >= 0 ? "gain" : "loss"} of ${money0(Math.abs(gain))}${crypto ? "." : ` (${signedPercent(port.unrealized_gain_pct)}). The value is ${move(port.range_change)} over the last month, deposits included.`}`, {
      rows: ranked.slice(0, 10).map((h) => ({ label: h.asset, value: money0(h.value), hint: `${signed0(h.gain)} unrealized` })),
      link: { label: "Open investments", href: "/investments" },
    });
  }

  if (/budget|on track|on pace|over ?spend/.test(q)) {
    const b = await getBudgetStatus(p.explicit ? p.from : undefined);
    const over = b.budgeted.filter((l) => l.spent > l.available);
    const category = findCategory(q, categories);
    const one = category && b.budgeted.find((l) => l.category_id === category.category_id);
    if (one) {
      return reply("budget", `${one.name}: ${money0(one.spent)} spent of ${money0(one.available)}, ${one.remaining >= 0 ? `${money0(one.remaining)} left` : `${money0(-one.remaining)} over`}.`, {
        understood: { category: one.name, period: formatMonth(`${b.month}-01`) }, link: { label: "Open budgets", href: "/budgets" },
      });
    }
    return reply("budget", b.budgeted.length === 0 ? "You have no budgets for that month yet." :
      `You have spent ${money0(b.total_spent)} of ${money0(b.total_budget)}${b.is_current ? `, which is ${money0(Math.abs(b.pace_difference))} ${b.pace_difference >= 0 ? "under" : "over"} pace for day ${b.day}` : ""}. ${over.length === 0 ? "No category is over its budget." : `Over budget: ${over.map((l) => l.name).join(", ")}.`}`, {
      understood: { period: formatMonth(`${b.month}-01`) },
      rows: b.budgeted.toSorted((x, y) => y.progress - x.progress).slice(0, 8).map((l) => ({ label: l.name, value: `${money0(l.spent)} of ${money0(l.available)}`, hint: percent(l.progress, 0) })),
      link: { label: "Open budgets", href: "/budgets" },
    });
  }

  if (/net ?worth|how much (am i|are we) worth|total assets/.test(q)) {
    const n = await getNetWorth("3M");
    return reply("net_worth", `Your net worth is ${money0(n.net_worth)}: ${money0(n.assets)} in assets less ${money0(n.liabilities)} owed. That is ${move(n.change)} over three months.`, {
      rows: n.groups.map((g) => ({ label: { cash: "Cash", credit: "Credit cards", investment: "Investments", crypto: "Crypto", loan: "Loans", property: "Property" }[g.kind], value: money0(g.liability ? -g.total : g.total), hint: `${signed0(g.change_30d)} in 30 days` })),
      chart: n.points.filter((_, i) => i % 7 === 0).map((x) => ({ label: formatShort(x.date), value: x.net })),
      link: { label: "Open accounts", href: "/accounts" },
    });
  }

  if (/sav(e|ed|ing) rate|savings rate|did i save|have i saved|am i saving|saved? (last|this|in)/.test(q)) {
    const f = await flowBetween(p.from, p.to);
    return reply("savings", f.savings_rate == null ? `No income is recorded for ${p.label}, so there is no savings rate to work out.` :
      `You kept ${money0(f.net)} of ${money0(f.income)} ${during(p)}, a savings rate of ${percent(f.savings_rate)}.`, {
      understood: { period: p.label },
      chart: (await monthlyCashFlow(12)).map((m) => ({ label: formatMonth(`${m.month}-01`).slice(0, 3), value: m.net })),
      link: { label: "Open cash flow", href: "/cash-flow" },
    });
  }

  if (/income|earn|paycheck|made this|make (last|this)|paid me/.test(q)) {
    const f = await flowBetween(p.from, p.to);
    const t = await listTransactions({ kind: "income", from: p.from, to: p.to, excluded: false, limit: 12 });
    return reply("income", `You brought in ${money(f.income)} ${during(p)}.`, {
      understood: { period: p.label },
      rows: t.items.map((x) => ({ label: x.merchant, value: money(x.amount), hint: formatShort(x.txn_date) })),
      link: { label: "See the transactions", href: `/transactions?kind=income&${period(p)}` },
    });
  }

  if (/review/.test(q)) {
    const t = await listTransactions({ reviewed: false, limit: 10 });
    return reply("needs_review", t.total === 0 ? "Nothing needs review." : `${t.total} transactions need review.`, {
      rows: t.items.map((x) => ({ label: x.merchant, value: money(x.amount), hint: formatShort(x.txn_date) })),
      link: { label: "Open the review queue", href: "/transactions?reviewed=false" },
    });
  }

  const spendingWords = /spen[dt]|spending|cost|paid|pay|charge|purchase|bought|transaction|expens|merchant|categor|compare|versus|\bvs\b|average/.test(q);

  if (/\b(debt|owe)\b/.test(q) || (/balance|how much (cash|money)|\bcash\b|in my .*(account|savings|checking|card)/.test(q) && !spendingWords) || (account && !spendingWords)) {
    const debt = /\b(debt|owe)\b/.test(q);
    const list = account && !debt ? [account] : accounts.filter((a) => (debt ? a.net_value < 0 : /card/.test(q) ? a.kind === "credit" : a.kind === "cash"));
    const total = list.reduce((s, a) => s + a.balance, 0);
    return reply("balance", list.length === 0 ? "No matching account." :
      account && !debt ? `${account.name} ${account.net_value < 0 ? "has a balance owed of" : "holds"} ${money(account.balance)} as of ${account.balance_date ? formatFull(account.balance_date) : "today"}.`
        : `You ${debt || /card/.test(q) ? "owe" : "have"} ${money(total)} across ${list.length} ${list.length === 1 ? "account" : "accounts"}.`, {
      understood: { account: account?.name },
      rows: list.map((a) => ({ label: a.name, value: money(a.balance), hint: a.institution ?? undefined, href: `/accounts/${a.account_id}` })),
      link: account && !debt ? { label: `Open ${account.name}`, href: `/accounts/${account.account_id}` } : { label: "Open accounts", href: "/accounts" },
    });
  }

  if (/biggest|largest|most expensive|highest/.test(q) && !/categor|merchant/.test(q)) {
    const category = findCategory(q, categories);
    const range = p.explicit ? p : { from: addDays(today, -29), to: today, label: "the last 30 days", explicit: false };
    const t = await listTransactions({
      kind: "expense", from: range.from, to: range.to, category_id: category ? [category.category_id] : undefined,
      account_id: account ? [account.account_id] : undefined, excluded: false, sort: "amount:asc", limit: 60,
    });
    // Rent is a big payment but not what anyone means by a purchase.
    const fixed = new Set(categories.filter((c) => c.is_fixed).map((c) => c.category_id));
    const items = t.items.filter((x) => category || !/purchase|bought|buy/.test(q) || !fixed.has(x.category_id ?? "")).slice(0, 10);
    return reply("largest_transactions", items.length === 0 ? `No spending found for ${range.label}.` :
      `Your biggest purchase ${during(range)} was ${money(-items[0].amount)} at ${items[0].merchant} on ${formatFull(items[0].txn_date)}.`, {
      understood: { period: range.label, category: category?.name, account: account?.name },
      rows: items.map((x) => ({ label: x.merchant, value: money(-x.amount), hint: `${formatShort(x.txn_date)}${x.category_name ? `, ${x.category_name}` : ""}` })),
      link: { label: "See them all", href: `/transactions?${period(range)}&sort=amount:asc` },
    });
  }

  const merchant = await findMerchant(q, today);
  const category = findCategory(q, categories);
  // "at Starbucks" names a merchant even when the word also matches a category.
  const useMerchant = merchant && (!category || has(q, merchant) || /\b(at|from|to)\b/.test(q)) ? merchant : undefined;

  if (spendingWords || useMerchant || category || /where|money go/.test(q)) {
    if (/average|typical|per month|a month|monthly/.test(q)) {
      const start = addMonths(monthStart(today), -6);
      const end = addDays(monthStart(today), -1);
      const rows = await sql<{ month: string; spent: number }>(
        `select date_trunc('month', txn_date)::date as month, -sum(amount) as spent from transaction_lines
         where line_kind = 'expense' and not excluded and txn_date between $1 and $2
           and ($3::text is null or category_id = $3) and ($4::text is null or merchant = $4) group by 1 order by 1`,
        [start, end, useMerchant ? null : (category?.category_id ?? null), useMerchant ?? null],
      );
      const average = rows.reduce((s, r) => s + r.spent, 0) / Math.max(1, rows.length);
      const what = useMerchant ? ` at ${useMerchant}` : category ? ` on ${category.name}` : "";
      return reply("average_spending", `You average ${money0(average)} a month${what}, over the last ${rows.length} full months.`, {
        understood: { category: useMerchant ? undefined : category?.name, merchant: useMerchant },
        rows: rows.map((r) => ({ label: formatMonth(r.month), value: money0(r.spent) })),
        chart: rows.map((r) => ({ label: formatMonth(r.month).slice(0, 3), value: r.spent })),
        link: { label: "Open cash flow", href: "/cash-flow" },
      });
    }
    // Comparing a month in progress with a whole one would mislead, so match the days.
    const inProgress = p.from === monthStart(p.from) && p.to === today && p.from.slice(0, 7) === today.slice(0, 7);
    const prior = p.from === monthStart(p.from) && p.from.slice(0, 7) === p.to.slice(0, 7)
      ? { from: addMonths(p.from, -1), to: inProgress ? addMonths(p.from, -1, 1).slice(0, 8) + String(Math.min(dayOfMonth(today), dayOfMonth(monthEnd(addMonths(p.from, -1))))).padStart(2, "0") : monthEnd(addMonths(p.from, -1)) }
      : undefined;
    if (useMerchant) {
      const t = await listTransactions({ search: useMerchant, from: p.from, to: p.to, kind: "expense", excluded: false, limit: 1000 });
      const own = t.items.filter((x) => x.merchant === useMerchant);
      const total = -own.reduce((s, x) => s + x.amount, 0);
      return reply("merchant_spending", `You spent ${money(total)} at ${useMerchant} ${during(p)}, across ${own.length} ${own.length === 1 ? "transaction" : "transactions"}.`, {
        understood: { merchant: useMerchant, period: p.label },
        rows: own.slice(0, 10).map((x) => ({ label: formatFull(x.txn_date), value: money(-x.amount), hint: x.category_name ?? undefined })),
        link: { label: "See the transactions", href: `/transactions?search=${encodeURIComponent(useMerchant)}&${period(p)}` },
      });
    }
    const s = await spendingByCategory(p.from, p.to, prior);
    if (category && category.kind === "expense") {
      const c = s.categories.find((x) => x.category_id === category.category_id);
      const top = await topMerchants(p.from, p.to, { category_id: category.category_id, limit: 8 });
      const diff = (c?.spent ?? 0) - (c?.previous ?? 0);
      return reply("category_spending", `You spent ${money(c?.spent ?? 0)} on ${category.name} ${during(p)}${c && c.previous > 0 ? `, ${money0(Math.abs(diff))} ${diff >= 0 ? "more" : "less"} than ${inProgress ? "the same days last month" : "the period before"} (${money(c.previous)})` : ""}.`, {
        understood: { category: category.name, period: p.label },
        rows: top.map((m) => ({ label: m.merchant, value: money(m.spent), hint: `${m.transactions}\u00d7` })),
        link: { label: "See the transactions", href: `/transactions?category_id=${category.category_id}&${period(p)}` },
      });
    }
    if (/merchant|store|shop at|where do i/.test(q)) {
      const top = await topMerchants(p.from, p.to);
      return reply("top_merchants", top.length === 0 ? `No spending found for ${p.label}.` : `You spent the most at ${top[0].merchant} ${during(p)}: ${money(top[0].spent)}.`, {
        understood: { period: p.label },
        rows: top.map((m) => ({ label: m.merchant, value: money(m.spent), hint: `${m.transactions}\u00d7`, href: `/transactions?search=${encodeURIComponent(m.merchant)}&${period(p)}` })),
        link: { label: "Open cash flow", href: "/cash-flow" },
      });
    }
    const spent = s.categories.filter((c) => c.spent > 0);
    const diff = s.total - s.previous_total;
    return reply("spending", spent.length === 0 ? `No spending found for ${p.label}.` :
      `You spent ${money(s.total)} ${during(p)}${s.previous_total > 0 ? `, ${money0(Math.abs(diff))} ${diff >= 0 ? "more" : "less"} than ${inProgress ? "the same days last month" : "the period before"}` : ""}. ${spent[0].name} was the largest category at ${money0(spent[0].spent)}.`, {
      understood: { period: p.label },
      rows: spent.slice(0, 10).map((c) => ({ label: c.name, value: money(c.spent), hint: percent(c.share, 0), href: `/transactions?category_id=${c.category_id ?? "none"}&${period(p)}` })),
      link: { label: "Open cash flow", href: "/cash-flow" },
    });
  }

  return reply("unknown", "I couldn't match that to something I can look up. Try asking about spending, a category or merchant, bills, budgets, net worth, card credits, investments or trades.");
}
