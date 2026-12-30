import type { Range } from "@/lib/dates";
import { listAccounts, setBalance } from "./accounts";
import { hyperliquidUsdPrice } from "./chain/hyperliquid";
import { hiddenHyperliquidAccountIds, isHyperliquid, uncountedHyperliquidAccountIds, visibleHoldings } from "./holdings-view";
import { syncCoinbaseIfDue } from "./coinbase";
import { repairEmptyWallets } from "./holdings-repair";
import { syncKrakenIfDue } from "./kraken";
import { closeOn, historicalCloses } from "./prices";
import { BENCHMARKS, benchmarkCloses, indexTo, type BenchmarkId } from "./benchmarks";
import { sql } from "./db";
import { balanceSeries } from "./networth";
import { sectorFor } from "./sectors";
import { getToday, round2 } from "./settings";

async function accountPoints(accountId: string, dates: string[]) {
  const rows = await sql<{ balance_date: string; balance: number }>(
    "select balance_date, balance from balance_history where account_id = $1 order by balance_date",
    [accountId],
  );
  let i = 0;
  let last = 0;
  return dates.map((date) => {
    for (; i < rows.length && rows[i].balance_date <= date; i++) last = rows[i].balance;
    return { date, net: last, assets: last, liabilities: 0 };
  });
}

export type Holding = {
  asset: string;
  asset_name: string | null;
  asset_class: string;
  account_id: string | null;
  account_name: string | null;
  institution: string | null;
  quantity: number | null;
  price: number | null;
  value: number;
  cost_basis: number | null;
  gain: number | null;
  gain_pct: number | null;
  snapshot_date: string;
  /** Change in value since the previous snapshot of the same account. */
  change: number | null;
  weight: number;
  /** Share of the portfolio balance, including money that has no holding row. */
  portfolio_weight: number;
  sector: string;
};

const CRYPTO = new Set([
  "BTC", "ETH", "SOL", "USDC", "USDT", "DOGE", "ADA", "AVAX", "MATIC", "LINK", "DOT", "XRP", "LTC",
  "ZEC", "HYPE", "BCH", "XLM", "ATOM", "UNI", "AAVE", "SHIB",
]);
const CRYPTO_VENUE = /coinbase|kraken|hyperliquid/i;

/** Every position in each account's most recent snapshot. */
const missingPrice = (row: { quantity: number | null; price: number | null; value: number }) =>
  Boolean(row.quantity) && !((row.price ?? 0) > 0 && row.value > 0);

async function priceMissing(rows: { asset: string; asset_class: string; account_id: string | null; institution: string | null; account_name: string | null; source?: string | null; quantity: number | null; price: number | null; value: number; cost_basis?: number | null; snapshot_date: string }[]) {
  const today = await getToday();
  const repaired = new Set<string>();
  for (const row of rows) {
    const hyperliquid = isHyperliquid(row);
    // Perp value is open profit or loss, and vault and staked rows are not spot tokens.
    const spotHolding = hyperliquid && !/-PERP$/i.test(row.asset) && row.asset.toUpperCase() !== "HL-VAULTS" && !/-STAKED$/i.test(row.asset);
    if (!row.quantity) continue;
    if (!spotHolding && !missingPrice(row)) continue;
    const crypto = hyperliquid || row.asset_class === "Crypto" || CRYPTO.has(row.asset.toUpperCase()) || CRYPTO_VENUE.test(`${row.institution ?? ""} ${row.account_name ?? ""}`);
    if (!crypto) continue;
    let price: number | null = null;
    if (spotHolding) {
      try { price = await hyperliquidUsdPrice(row.asset); } catch { price = null; }
    } else if (!missingPrice(row)) {
      continue;
    }
    if (price == null && !hyperliquid) {
      const { closes, cash } = await historicalCloses(row.asset, row.snapshot_date || today, today, { crypto: true });
      price = cash ? null : closeOn(closes, today)?.close ?? null;
    }
    if (price == null || !(price > 0)) continue;
    if (row.price === price && row.value === round2(row.quantity * price)) continue;
    row.price = price;
    row.value = round2(row.quantity * price);
    if (row.account_id) repaired.add(row.account_id);
    if (row.account_id) {
      await sql(
        `update positions_snapshots set price = $4, value_usd = $5
         where account_id = $1 and snapshot_date = $2 and upper(asset) = any($3::varchar[])`,
        [row.account_id, row.snapshot_date, [row.asset.toUpperCase(), ({ BTC: "UBTC", ETH: "UETH", SOL: "USOL" } as Record<string, string>)[row.asset.toUpperCase()] ?? row.asset.toUpperCase()], price, row.value],
      );
    }
  }
  for (const accountId of repaired) {
    const held = rows.filter((row) => row.account_id === accountId);
    const value = round2(held.reduce((sum, row) => sum + row.value, 0));
    if (!held.some((row) => isHyperliquid(row))) continue;
    await setBalance(sql, accountId, today, value, "positions");
  }
}

export async function getHoldings(filter: { account_id?: string; asset_class?: string } = {}): Promise<Holding[]> {
  await syncKrakenIfDue();
  await syncCoinbaseIfDue();
  await repairEmptyWallets();
  type Row = Omit<Holding, "asset_class" | "gain" | "gain_pct" | "change" | "weight" | "portfolio_weight" | "sector"> & {
    asset_class: string | null; prev_value: number | null; ledger_name: string | null; source: string | null;
  };
  const rows = await sql<Row>(
    `with latest as (select account_id, max(snapshot_date) as d from positions_snapshots group by account_id),
      prior as (select p.account_id, max(p.snapshot_date) as d from positions_snapshots p
        join latest l on l.account_id is not distinct from p.account_id and p.snapshot_date < l.d group by p.account_id)
     select p.asset, p.asset_name, p.account_id, coalesce(pr.nickname, a.account_name, p.account_name) as account_name,
       p.account_name as ledger_name, coalesce(p.source, a.source) as source,
       coalesce(a.institution, p.institution) as institution, p.quantity, p.price, coalesce(p.value_usd, 0) as value,
       p.cost_basis_usd as cost_basis, p.snapshot_date,
       case when a.source = 'wallet' then case when p.asset like '%-PERP' then 'Perps' else 'Crypto' end
         else coalesce(m.asset_class, (select t.asset_class from trades t where t.asset = p.asset and t.asset_class is not null
           and not coalesce(t.excluded, false) and t.source is distinct from 'wallet' order by t.trade_date desc limit 1)) end as asset_class,
       (select sum(o.value_usd) from positions_snapshots o join prior x on x.account_id is not distinct from o.account_id
         and x.d = o.snapshot_date where o.account_id is not distinct from p.account_id and o.asset = p.asset) as prev_value
     from positions_snapshots p
     join latest l on l.account_id is not distinct from p.account_id and l.d = p.snapshot_date
     left join accounts a on a.account_id = p.account_id
     left join account_profiles pr on pr.account_id = p.account_id
     left join asset_meta m on m.asset = p.asset
     where coalesce(a.active, true)
     order by p.value_usd desc nulls last`,
  );
  const mapped = rows.map(({ prev_value, ledger_name, ...r }) => ({
    ...r,
    ledger_name,
    asset_class: classLabel(r.asset_class, r.asset) === "Other" && CRYPTO_VENUE.test(`${r.institution ?? ""} ${r.account_name ?? ""}`)
      ? "Crypto" : classLabel(r.asset_class, r.asset),
    gain: r.cost_basis == null ? null : round2(r.value - r.cost_basis),
    gain_pct: r.cost_basis ? (r.value - r.cost_basis) / r.cost_basis : null,
    change: prev_value == null ? null : round2(r.value - prev_value),
  }));
  const shaped = visibleHoldings(mapped)
    .filter((h) => (!filter.account_id || h.account_id === filter.account_id) && (!filter.asset_class || h.asset_class.toLowerCase() === filter.asset_class.toLowerCase()));
  await priceMissing(shaped);
  for (const row of shaped) {
    row.gain = row.cost_basis == null ? null : round2(row.value - row.cost_basis);
    row.gain_pct = row.cost_basis ? (row.value - row.cost_basis) / row.cost_basis : null;
  }
  const total = shaped.reduce((s, h) => s + h.value, 0);
  const accounts = await listAccounts();
  const portfolio = accounts
    .filter((a) => (a.kind === "investment" || a.kind === "crypto") && !hiddenHyperliquidAccountIds(accounts, mapped).has(a.account_id) && (!filter.account_id || a.account_id === filter.account_id))
    .reduce((s, a) => s + a.balance, 0);
  const base = portfolio > 0 ? portfolio : total;
  return shaped.map(({ ledger_name: _ledger, source: _source, ...h }) => ({
    ...h,
    weight: total > 0 ? h.value / total : 0,
    portfolio_weight: base > 0 ? h.value / base : 0,
    sector: sectorFor(h.asset, h.asset_class),
  }));
}

export type AccountCoverage = {
  account_id: string;
  name: string;
  institution: string | null;
  balance: number;
  holdings_value: number;
  unallocated: number;
  coverage: "full" | "partial" | "balance_only" | "empty";
  positions: number;
  gap_note: string | null;
};

/** How much of each investment account's balance is explained by its latest holdings. */
export async function accountCoverage(accountId?: string): Promise<AccountCoverage[]> {
  const holdings = await getHoldings();
  const accounts = await listAccounts();
  const hidden = hiddenHyperliquidAccountIds(accounts);
  const notes = await gapNotes(accounts.map((a) => a.account_id));
  return accounts
    .filter((a) => (a.kind === "investment" || a.kind === "crypto") && !hidden.has(a.account_id) && (!accountId || a.account_id === accountId))
    .map((a) => {
      const rows = holdings.filter((h) => h.account_id === a.account_id);
      const holdings_value = round2(rows.reduce((s, h) => s + h.value, 0));
      const unallocated = round2(a.balance - holdings_value);
      const coverage = a.balance === 0 && rows.length === 0 ? "empty" as const
        : rows.length === 0 ? "balance_only" as const
        : Math.abs(unallocated) > 1 ? "partial" as const
        : "full" as const;
      return {
        account_id: a.account_id, name: a.name, institution: a.institution, balance: a.balance,
        holdings_value, unallocated, coverage, positions: rows.length,
        gap_note: coverage === "partial" || coverage === "balance_only" ? notes.get(a.account_id) ?? null : null,
      };
    })
    .sort((a, b) => b.balance - a.balance);
}

/** Why an account balance and its holdings disagree, from the trades and snapshot dates already stored. */
async function gapNotes(accountIds: string[]) {
  const notes = new Map<string, string>();
  if (accountIds.length === 0) return notes;
  const rows = await sql<{ account_id: string; snapshot_date: string | null; balance_date: string | null; missing: string | null }>(
    `with latest as (
       select account_id, max(snapshot_date) as snapshot_date from positions_snapshots
       where account_id = any($1::varchar[]) group by account_id
     ), held as (
       select p.account_id, upper(p.asset) as asset from positions_snapshots p
       join latest l on l.account_id = p.account_id and l.snapshot_date = p.snapshot_date
     )
     select a.account_id, l.snapshot_date::text as snapshot_date, b.balance_date::text as balance_date,
       (select string_agg(distinct t.asset, ', ') from trades t
         where t.account_id = a.account_id and not coalesce(t.excluded, false) and t.asset is not null
           and upper(t.asset) not in (select asset from held h where h.account_id = a.account_id)
           and lower(coalesce(t.side, '')) like 'buy%') as missing
     from accounts a
     left join latest l on l.account_id = a.account_id
     left join lateral (select balance_date from balance_history h where h.account_id = a.account_id order by balance_date desc limit 1) b on true
     where a.account_id = any($1::varchar[])`,
    [accountIds],
  );
  for (const row of rows) {
    if (row.missing) notes.set(row.account_id, `Trades include ${row.missing}, which the latest holdings do not.`);
    else if (row.snapshot_date && row.balance_date && row.balance_date > row.snapshot_date) {
      notes.set(row.account_id, `Balance is from ${row.balance_date}; holdings are from ${row.snapshot_date}.`);
    }     else if (!row.snapshot_date) notes.set(row.account_id, "No holdings snapshot is stored.");
    else notes.set(row.account_id, "The balance is higher than the holdings. The gap may be cash or a fund with no row.");
  }
  const named = await sql<{ account_id: string; name: string }>(
    `select a.account_id, concat_ws(' ', p.nickname, a.account_name, a.institution, a.account_id) as name
     from accounts a left join account_profiles p on p.account_id = a.account_id
     where a.account_id = any($1::varchar[])`,
    [accountIds],
  );
  for (const row of named) {
    if (/empower/i.test(row.name) && notes.has(row.account_id)) notes.set(row.account_id, "Not itemized by Empower");
  }
  return notes;
}

function remainderSlices(accounts: AccountCoverage[]) {
  return accounts.flatMap((a) => {
    if (a.coverage === "balance_only" && a.balance > 1) {
      return [{ key: `balance:${a.account_id}`, label: `${a.name} · balance only`, value: a.balance }];
    }
    if (a.coverage === "partial" && a.unallocated > 1) {
      return [{ key: `unallocated:${a.account_id}`, label: /empower/i.test(`${a.name} ${a.institution ?? ""}`) ? "Not itemized by Empower" : `${a.name} · unallocated`, value: a.unallocated }];
    }
    return [];
  });
}

/** Realized gain from recorded buys and sells, first in first out. Unmatched sells are left out. */
export async function realizedGain(accountId?: string) {
  const rows = await sql<{ account_id: string | null; asset: string | null; side: string | null; quantity: number | null; notional_usd: number | null; fee: number | null; trade_date: string | null }>(
    `select account_id, asset, side, quantity, notional_usd, fee, trade_date from trades
     where not coalesce(is_cash_sweep, false) and not coalesce(excluded, false) and ($1::varchar is null or account_id = $1)
     order by trade_date nulls last, trade_ts_utc nulls last, trade_key`,
    [accountId ?? null],
  );
  const lots = new Map<string, { qty: number; cost: number }[]>();
  let realized = 0;
  let matched = 0;
  let unmatched = 0;
  for (const t of rows) {
    const qty = Math.abs(t.quantity ?? 0);
    const notional = Math.abs(t.notional_usd ?? 0);
    if (!t.asset || qty === 0) continue;
    const key = `${t.account_id ?? ""}|${t.asset}`;
    const book = lots.get(key) ?? [];
    if (/^buy/i.test(t.side ?? "")) {
      book.push({ qty, cost: notional + Math.abs(t.fee ?? 0) });
      lots.set(key, book);
      continue;
    }
    if (!/^sell/i.test(t.side ?? "")) continue;
    let left = qty;
    let cost = 0;
    while (left > 1e-8 && book.length) {
      const lot = book[0];
      const take = Math.min(left, lot.qty);
      const portion = take / lot.qty;
      cost += lot.cost * portion;
      lot.qty -= take;
      lot.cost -= lot.cost * portion;
      left -= take;
      if (lot.qty <= 1e-8) book.shift();
    }
    lots.set(key, book);
    const filled = qty - left;
    if (filled > 1e-8) {
      realized += notional * (filled / qty) - cost;
      matched += 1;
    }
    if (left > 1e-6) unmatched += 1;
  }
  return { realized: round2(realized), matched_sells: matched, unmatched_sells: unmatched };
}

const CLASS_NAMES: Record<string, string> = {
  stock: "Stocks", stocks: "Stocks", equity: "Stocks", equities: "Stocks", etf: "ETFs", etfs: "ETFs",
  fund: "Funds", mutual_fund: "Funds", "mutual fund": "Funds", bond: "Bonds", bonds: "Bonds", fixed_income: "Bonds",
  crypto: "Crypto", cryptocurrency: "Crypto", token: "Crypto", cash: "Cash", money_market: "Cash", option: "Options",
  options: "Options",
};
function classLabel(raw: string | null, asset: string) {
  if (!raw) return CRYPTO.has(asset.toUpperCase()) ? "Crypto" : asset.toUpperCase() === "USD" ? "Cash" : "Other";
  return CLASS_NAMES[raw.toLowerCase()] ?? raw;
}

export type Slice = { key: string; label: string; value: number; share: number };

function allocate(rows: { key: string; label: string; value: number }[]): Slice[] {
  const by = new Map<string, { label: string; value: number }>();
  for (const r of rows) {
    const s = by.get(r.key) ?? { label: r.label, value: 0 };
    s.value += r.value;
    by.set(r.key, s);
  }
  const total = [...by.values()].reduce((s, x) => s + x.value, 0);
  return [...by]
    .map(([key, s]) => ({ key, label: s.label, value: round2(s.value), share: total > 0 ? s.value / total : 0 }))
    .sort((a, b) => b.value - a.value);
}

export async function getPortfolio(range: Range = "6M", opts: { account_id?: string; benchmark?: string } = {}) {
  const allHoldings = await getHoldings(opts.account_id ? { account_id: opts.account_id } : {});
  const [accounts, series] = await Promise.all([
    listAccounts(),
    balanceSeries(range, ["investment", "crypto"]),
  ]);
  const holdings = allHoldings;
  const today = series.today;
  const hidden = uncountedHyperliquidAccountIds(accounts);
  const invested = accounts.filter((a) => (a.kind === "investment" || a.kind === "crypto") && !hidden.has(a.account_id) && (!opts.account_id || a.account_id === opts.account_id));
  const points = opts.account_id
    ? await accountPoints(opts.account_id, series.points.map((p) => p.date))
    : series.points;
  const total = round2(invested.reduce((s, a) => s + a.balance, 0));
  const withCost = holdings.filter((h) => h.cost_basis != null);
  const cost = round2(withCost.reduce((s, h) => s + (h.cost_basis ?? 0), 0));
  const gain = round2(withCost.reduce((s, h) => s + (h.gain ?? 0), 0));
  const held = holdings.reduce((s, h) => s + h.value, 0);
  const first = points[0] ?? { date: today, net: 0 };
  const last = points[points.length - 1] ?? first;
  const change = round2(last.net - first.net);
  const coverage = await accountCoverage(opts.account_id);
  const remainder = remainderSlices(coverage);
  // If holdings and balances disagree in a way the per-account remainder does not explain,
  // keep one portfolio-level slice so the class chart still adds up to the balance total.
  const explained = round2(held + remainder.reduce((s, r) => s + r.value, 0));
  const gap = round2(total - explained);
  const other = [
    ...remainder,
    ...(Math.abs(gap) > 1 ? [{ key: "Not itemized", label: gap > 0 ? "Not itemized" : "Holdings above balance", value: Math.abs(gap) }] : []),
  ];
  const seriesPoints = points.map((p) => ({ date: p.date, value: p.net }));
  const bench = BENCHMARKS.find((b) => b.id === opts.benchmark);
  const closes = bench && seriesPoints.length ? await benchmarkCloses(bench.id as BenchmarkId, seriesPoints[0].date, today) : [];
  const indexed = bench ? indexTo(seriesPoints, closes) : [];
  const movers = holdings
    .filter((h) => h.change != null && h.change !== 0)
    .sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
    .slice(0, 6)
    .map((h) => ({ asset: h.asset, asset_name: h.asset_name, change: h.change, value: h.value, account_name: h.account_name }));
  const previous = points.length > 1 ? points[points.length - 2] : null;
  const dayChange = previous ? round2(last.net - previous.net) : null;
  const [realized, income, recent] = await Promise.all([
    realizedGain(opts.account_id),
    incomeSummary(opts.account_id),
    listTrades({ account_id: opts.account_id, limit: 8 }),
  ]);
  const portfolioTotal = total > 0 ? total : held;
  return {
    as_of: today,
    range,
    total_value: total,
    holdings_value: round2(held),
    unallocated: round2(coverage.reduce((s, a) => s + Math.max(0, a.unallocated), 0)),
    cost_basis: cost,
    unrealized_gain: gain,
    unrealized_gain_pct: cost > 0 ? gain / cost : null,
    realized_gain: realized.realized,
    realized_matched_sells: realized.matched_sells,
    realized_unmatched_sells: realized.unmatched_sells,
    day_change: dayChange,
    day_change_pct: previous && previous.net > 0 && dayChange !== null ? dayChange / previous.net : null,
    income_ytd: income.ytd,
    income_total: income.total,
    range_change: change,
    range_change_pct: first.net > 0 ? change / first.net : null,
    accounts: coverage,
    allocation: {
      by_class: allocate([...holdings.map((h) => ({ key: h.asset_class, label: h.asset_class, value: h.value })), ...other]),
      by_sector: allocate([...holdings.map((h) => ({ key: h.sector, label: h.sector, value: h.value })), ...other]),
      by_account: allocate(invested.map((a) => ({ key: a.account_id, label: a.name, value: a.balance }))),
      by_asset: allocate([...holdings.map((h) => ({ key: h.asset, label: h.asset_name || h.asset, value: h.value })), ...other]),
    },
    points: seriesPoints,
    movers,
    recent_trades: recent.items,
    recent_income: income.recent,
    holdings: holdings.map((h) => ({ ...h, portfolio_weight: portfolioTotal > 0 ? h.value / portfolioTotal : 0 })),
    benchmark: bench ? {
      id: bench.id,
      label: bench.label,
      points: indexed,
      change_pct: indexed.length > 1 ? indexed[indexed.length - 1].benchmark / 100 - 1 : null,
      portfolio_pct: indexed.length > 1 ? indexed[indexed.length - 1].portfolio / 100 - 1 : null,
    } : null,
  };
}

async function incomeSummary(accountId?: string) {
  const today = await getToday();
  const year = `${today.slice(0, 4)}-01-01`;
  const rows = await sql<{ flow_key: string; flow_date: string | null; flow_type: string | null; amount: number | null; asset: string | null; account_name: string | null }>(
    `select flow_key, flow_date, flow_type, amount, asset, account_name from cash_flows
     where ($1::varchar is null or account_id = $1)
       and (lower(coalesce(flow_type, '')) like '%dividend%' or lower(coalesce(flow_type, '')) like '%interest%' or lower(coalesce(flow_type, '')) like '%income%')
     order by flow_date desc nulls last`,
    [accountId ?? null],
  );
  const total = round2(rows.reduce((s, r) => s + (r.amount ?? 0), 0));
  const ytd = round2(rows.filter((r) => (r.flow_date ?? "") >= year).reduce((s, r) => s + (r.amount ?? 0), 0));
  return { total, ytd, recent: rows.slice(0, 6) };
}

export type Trade = {
  trade_key: string; source: string | null; account_id: string | null; institution: string | null;
  account_name: string | null; trade_date: string | null; trade_ts_utc: string | null; asset: string | null;
  asset_name: string | null; asset_class: string | null; side: string | null; quantity: number | null;
  price: number | null; notional_usd: number | null; fee: number | null; fee_asset: string | null;
  order_id: string | null; tx_hash: string | null; raw_type: string | null; is_cash_sweep: boolean | null;
  ingested_at: string | null;
};
export type TradeFilter = {
  account_id?: string; asset?: string; side?: string; asset_class?: string; from?: string; to?: string;
  search?: string; include_cash_sweeps?: boolean; limit?: number; offset?: number;
};

function conditions(pairs: [string, unknown][], fixed: string[] = []) {
  const params: unknown[] = [];
  const parts = [...fixed];
  for (const [clause, value] of pairs) {
    if (value === undefined) continue;
    params.push(value);
    parts.push(clause.replaceAll("?", `$${params.length}`));
  }
  return { clause: parts.length ? `where ${parts.join(" and ")}` : "", params };
}

const contains = (s?: string) => (s ? `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined);

export async function listTrades(f: TradeFilter = {}) {
  await syncKrakenIfDue();
  const w = conditions(
    [
      ["account_id = ?", f.account_id],
      ["upper(asset) = upper(?)", f.asset],
      ["lower(side) = lower(?)", f.side],
      ["lower(asset_class) = lower(?)", f.asset_class],
      ["trade_date >= ?::date", f.from],
      ["trade_date <= ?::date", f.to],
      ["(asset ilike ? or asset_name ilike ? or account_name ilike ? or side ilike ? or raw_type ilike ?)", contains(f.search)],
    ],
    ["not coalesce(excluded, false)", ...(f.include_cash_sweeps ? [] : ["not coalesce(is_cash_sweep, false)"])],
  );
  const [items, [stats], [sweeps]] = await Promise.all([
    sql<Trade>(
      `select * from trades ${w.clause} order by trade_date desc nulls last, trade_ts_utc desc nulls last, trade_key
       limit ${f.limit ?? 100} offset ${f.offset ?? 0}`,
      w.params,
    ),
    sql<{ total: number; bought: number; sold: number; fees: number }>(
      `select count(*) as total,
         coalesce(sum(abs(notional_usd)) filter (where lower(side) like 'buy%'), 0) as bought,
         coalesce(sum(abs(notional_usd)) filter (where lower(side) like 'sell%'), 0) as sold,
         coalesce(sum(case when fee_asset is null or upper(fee_asset) in ('USD', 'USDC', 'USDT', 'USDT0', 'USDH', 'USDE') then fee
           when fee_asset = asset then fee * price else 0 end), 0) as fees from trades ${w.clause}`,
      w.params,
    ),
    sql<{ n: number }>("select count(*) as n from trades where is_cash_sweep and not coalesce(excluded, false)"),
  ]);
  return { items, ...stats, cash_sweeps: sweeps.n };
}

export type CashFlow = {
  flow_key: string; source: string | null; account_id: string | null; institution: string | null;
  account_name: string | null; flow_date: string | null; flow_ts_utc: string | null; flow_type: string | null;
  asset: string | null; amount: number | null; currency: string | null; notes: string | null; ingested_at: string | null;
};
export type CashFlowFilter = {
  account_id?: string; flow_type?: string; from?: string; to?: string; limit?: number; offset?: number;
};

export async function listCashFlows(f: CashFlowFilter = {}) {
  const w = conditions([
    ["account_id = ?", f.account_id],
    ["lower(flow_type) = lower(?)", f.flow_type],
    ["flow_date >= ?::date", f.from],
    ["flow_date <= ?::date", f.to],
  ]);
  const [items, [{ total }], by_type] = await Promise.all([
    sql<CashFlow>(
      `select * from cash_flows ${w.clause} order by flow_date desc nulls last, flow_key limit ${f.limit ?? 100} offset ${f.offset ?? 0}`,
      w.params,
    ),
    sql<{ total: number }>(`select count(*) as total from cash_flows ${w.clause}`, w.params),
    sql<{ flow_type: string; amount: number; count: number }>(
      `select coalesce(flow_type, 'other') as flow_type, coalesce(sum(amount), 0) as amount, count(*) as count
       from cash_flows ${w.clause} group by 1 order by abs(coalesce(sum(amount), 0)) desc`,
      w.params,
    ),
  ]);
  return { items, total, by_type };
}
