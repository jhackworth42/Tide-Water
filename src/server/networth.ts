import { addDays, diffDays, rangeStart, type Range } from "@/lib/dates";
import { isLiability, KINDS, listAccounts, type Kind } from "./accounts";
import { listOverrides, newerPlaidDates, overrideWins } from "./balance-overrides";
import { isHyperliquid, uncountedHyperliquidAccountIds } from "./holdings-view";
import { sql } from "./db";
import { getToday, round2 } from "./settings";

export type NetWorthPoint = { date: string; net: number; assets: number; liabilities: number };

/**
 * Daily totals from balance history. Each account carries its last known balance
 * forward. An inactive account stops counting after its last recorded balance.
 */
export async function balanceSeries(range: Range, kinds?: Kind[]) {
  const today = await getToday();
  return balanceSeriesFrom(rangeStart(range, today), kinds, today);
}

export async function balanceSeriesFrom(wanted: string | null, kinds?: Kind[], asOf?: string) {
  const today = asOf ?? await getToday();
  const listed = await listAccounts({ include_inactive: true });
  const accounts = listed.filter(
    (a) => (!kinds || kinds.includes(a.kind)) && (a.include_in_net_worth || isHyperliquid(a)),
  );
  const byId = new Map(accounts.map((a) => [a.account_id, a]));
  const rows = (
    await sql<{ account_id: string; balance_date: string; balance: number }>(
      "select account_id, balance_date, balance from balance_history where balance_date <= $1 order by balance_date",
      [today],
    )
  ).filter((r) => byId.has(r.account_id));
  const first = rows[0]?.balance_date ?? today;
  const from = wanted ?? first;
  const start = from < first ? first : from;

  const span = diffDays(start, today);
  const step = span > 400 ? 7 : span > 200 ? 3 : 1;
  const last = new Map<string, number>();
  const points: NetWorthPoint[] = [];
  const overrides = (await listOverrides()).filter((row) => byId.has(row.account_id));
  const newer = await newerPlaidDates();
  let i = 0;
  // Steps back from today so the newest point is always today's.
  for (let date = addDays(today, -Math.floor(span / step) * step); date <= today; date = addDays(date, step)) {
    for (; i < rows.length && rows[i].balance_date <= date; i++) last.set(rows[i].account_id, rows[i].balance);
    for (const override of overrides) {
      if (overrideWins(override, newer.get(override.account_id), date)) last.set(override.account_id, override.balance);
    }
    const skipped = uncountedHyperliquidAccountIds(accounts, (id) => last.has(id) ? last.get(id)! : null);
    let assets = 0;
    let liabilities = 0;
    for (const [id, balance] of last) {
      const a = byId.get(id)!;
      if (skipped.has(id) || (!a.include_in_net_worth && !isHyperliquid(a))) continue;
      if (!a.active && (date === today || (a.balance_date ?? "") < date)) continue;
      if (isLiability(a.kind)) liabilities += balance;
      else assets += balance;
    }
    points.push({ date, assets: round2(assets), liabilities: round2(liabilities), net: round2(assets - liabilities) });
  }
  return { today, accounts, points };
}

export async function getNetWorth(range: Range = "6M") {
  const { today, accounts, points } = await balanceSeries(range);
  const now = points[points.length - 1];
  const change = round2(now.net - points[0].net);
  const todayBalances = new Map(accounts.map((a) => [a.account_id, a.balance]));
  const skippedToday = uncountedHyperliquidAccountIds(accounts, (id) => todayBalances.has(id) ? todayBalances.get(id)! : null);
  const groups = KINDS.map((kind) => {
    const list = accounts.filter((a) => a.kind === kind && a.active && !skippedToday.has(a.account_id) && (a.include_in_net_worth || isHyperliquid(a)));
    return {
      kind,
      liability: isLiability(kind),
      total: round2(list.reduce((s, a) => s + a.balance, 0)),
      change_30d: round2(list.reduce((s, a) => s + a.change_30d, 0)),
      accounts: list.length,
    };
  }).filter((g) => g.accounts > 0);
  return {
    as_of: today,
    range,
    net_worth: now.net,
    assets: now.assets,
    liabilities: now.liabilities,
    change,
    change_pct: points[0].net !== 0 ? change / Math.abs(points[0].net) : null,
    groups,
    points,
  };
}
