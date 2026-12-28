import type { Range } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { BENCHMARKS, benchmarkCloses, indexTo, type BenchmarkId } from "./benchmarks";
import { sql } from "./db";
import { balanceSeries } from "./networth";
import { round2 } from "./settings";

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
};

const CRYPTO = new Set(["BTC", "ETH", "SOL", "USDC", "USDT", "DOGE", "ADA", "AVAX", "MATIC", "LINK", "DOT", "XRP", "LTC"]);

/** Every position in each account's most recent snapshot. */
export async function getHoldings(filter: { account_id?: string; asset_class?: string } = {}): Promise<Holding[]> {
  type Row = Omit<Holding, "asset_class" | "gain" | "gain_pct" | "change" | "weight"> & {
    asset_class: string | null; prev_value: number | null;
  };
  const rows = await sql<Row>(
    `with latest as (select account_id, max(snapshot_date) as d from positions_snapshots group by account_id),
      prior as (select p.account_id, max(p.snapshot_date) as d from positions_snapshots p
        join latest l on l.account_id is not distinct from p.account_id and p.snapshot_date < l.d group by p.account_id)
     select p.asset, p.asset_name, p.account_id, coalesce(pr.nickname, a.account_name, p.account_name) as account_name,
       coalesce(a.institution, p.institution) as institution, p.quantity, p.price, coalesce(p.value_usd, 0) as value,
       p.cost_basis_usd as cost_basis, p.snapshot_date,
       case when a.source = 'wallet' then case when p.asset like '%-PERP' then 'Perps' else 'Crypto' end
         else coalesce(m.asset_class, (select t.asset_class from trades t where t.asset = p.asset and t.asset_class is not null
           and t.source is distinct from 'wallet' order by t.trade_date desc limit 1)) end as asset_class,
       (select sum(o.value_usd) from positions_snapshots o join prior x on x.account_id is not distinct from o.account_id
         and x.d = o.snapshot_date where o.account_id is not distinct from p.account_id and o.asset = p.asset) as prev_value
     from positions_snapshots p
     join latest l on l.account_id is not distinct from p.account_id and l.d = p.snapshot_date
     left join accounts a on a.account_id = p.account_id
     left join account_profiles pr on pr.account_id = p.account_id
     left join asset_meta m on m.asset = p.asset
     where coalesce(a.active, true) and ($1::varchar is null or p.account_id = $1)
     order by p.value_usd desc nulls last`,
    [filter.account_id ?? null],
  );
  const shaped = rows
    .map(({ prev_value, ...r }) => ({
      ...r,
      asset_class: classLabel(r.asset_class, r.asset),
      gain: r.cost_basis == null ? null : round2(r.value - r.cost_basis),
      gain_pct: r.cost_basis ? (r.value - r.cost_basis) / r.cost_basis : null,
      change: prev_value == null ? null : round2(r.value - prev_value),
    }))
    .filter((h) => !filter.asset_class || h.asset_class.toLowerCase() === filter.asset_class.toLowerCase());
  const total = shaped.reduce((s, h) => s + h.value, 0);
  return shaped.map((h) => ({ ...h, weight: total > 0 ? h.value / total : 0 }));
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
  const [allHoldings, accounts, series] = await Promise.all([
    getHoldings(opts.account_id ? { account_id: opts.account_id } : {}),
    listAccounts(),
    balanceSeries(range, ["investment", "crypto"]),
  ]);
  const holdings = allHoldings;
  const today = series.today;
  const invested = accounts.filter((a) => (a.kind === "investment" || a.kind === "crypto") && (!opts.account_id || a.account_id === opts.account_id));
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
  // Money an account holds beyond its listed positions, such as unswept cash.
  const rest = round2(total - held);
  const other = rest > 1 ? [{ key: "Not itemized", label: "Not itemized", value: rest }] : [];
  const seriesPoints = points.map((p) => ({ date: p.date, value: p.net }));
  const bench = BENCHMARKS.find((b) => b.id === opts.benchmark);
  const closes = bench && seriesPoints.length ? await benchmarkCloses(bench.id as BenchmarkId, seriesPoints[0].date, today) : [];
  const indexed = bench ? indexTo(seriesPoints, closes) : [];
  const movers = holdings
    .filter((h) => h.change != null && h.change !== 0)
    .sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
    .slice(0, 6)
    .map((h) => ({ asset: h.asset, asset_name: h.asset_name, change: h.change, value: h.value, account_name: h.account_name }));
  return {
    as_of: today,
    range,
    total_value: total,
    cost_basis: cost,
    unrealized_gain: gain,
    unrealized_gain_pct: cost > 0 ? gain / cost : null,
    range_change: change,
    range_change_pct: first.net > 0 ? change / first.net : null,
    allocation: {
      by_class: allocate([...holdings.map((h) => ({ key: h.asset_class, label: h.asset_class, value: h.value })), ...other]),
      by_account: allocate(invested.map((a) => ({ key: a.account_id, label: a.name, value: a.balance }))),
      by_asset: allocate(holdings.map((h) => ({ key: h.asset, label: h.asset, value: h.value }))),
    },
    points: seriesPoints,
    movers,
    benchmark: bench ? {
      id: bench.id,
      label: bench.label,
      points: indexed,
      change_pct: indexed.length > 1 ? indexed[indexed.length - 1].benchmark / 100 - 1 : null,
      portfolio_pct: indexed.length > 1 ? indexed[indexed.length - 1].portfolio / 100 - 1 : null,
    } : null,
  };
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
    f.include_cash_sweeps ? [] : ["not coalesce(is_cash_sweep, false)"],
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
    sql<{ n: number }>("select count(*) as n from trades where is_cash_sweep"),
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
