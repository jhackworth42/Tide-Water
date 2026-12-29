import { addMonths, monthsBetween } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { benchmarkCloses, type BenchmarkId } from "./benchmarks";
import { sql } from "./db";
import { getHoldings } from "./investments";
import { closeOn, historicalCloses, mapPool, priceCandidates, type Close } from "./prices";
import { getToday, round2 } from "./settings";

export const PERIODS = ["2026", "YTD", "1M", "3M", "1Y", "ALL"] as const;
export type Period = (typeof PERIODS)[number];
export const COMPARE = ["SPY", "VOO", "VTI", "QQQ", "BTC"] as const;
export type CompareId = (typeof COMPARE)[number];

const EXTERNAL = /deposit|withdraw|contribution|funding|transfer/i;
const CASH = /^(CASH|USD|USDC|USDT|USDH|USDT0|USDE)$/i;

export type Flow = { date: string; amount: number; action: "buy" | "sell"; label: string; invented: boolean };

export function windowFor(period: Period, today: string) {
  if (period === "2026") {
    const to = today < "2026-01-01" ? today : today > "2026-12-31" ? "2026-12-31" : today;
    return { from: "2026-01-01", to };
  }
  if (period === "ALL") return { from: "1900-01-01", to: today };
  if (period === "YTD") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  const months = { "1M": 1, "3M": 3, "1Y": 12 }[period];
  return { from: addMonths(today, -months), to: today };
}

/** Replay buys and sells into a benchmark. Sells that exceed the benchmark book are left unmatched. */
export function replayIntoBenchmark(flows: Flow[], closes: Close[], asOf: string) {
  const ordered = [...flows].filter((f) => f.amount > 0 && f.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  let shares = 0;
  let cash = 0;
  let unmatched = 0;
  let i = 0;
  const timeline: { date: string; value: number }[] = [];
  const mark = (date: string, price: number) => {
    while (i < ordered.length && ordered[i].date <= date) {
      const flow = ordered[i++];
      const px = closeOn(closes, flow.date)?.close ?? price;
      if (!(px > 0)) continue;
      if (flow.action === "buy") shares += flow.amount / px;
      else {
        const want = flow.amount / px;
        const take = Math.min(shares, want);
        shares -= take;
        cash += take * px;
        if (want - take > 1e-8) unmatched += (want - take) * px;
      }
    }
    timeline.push({ date, value: round2(shares * price + cash) });
  };
  for (const row of closes) {
    if (row.date > asOf) break;
    mark(row.date, row.close);
  }
  const last = closeOn(closes, asOf);
  if (last && (timeline.length === 0 || timeline[timeline.length - 1].date !== last.date)) mark(asOf, last.close);
  else if (i < ordered.length && last) mark(asOf, last.close);
  const value = last ? round2(shares * last.close + cash) : round2(cash);
  return { shares, cash: round2(cash), value, unmatched: round2(unmatched), timeline, priced: closes.length > 0 };
}

type TradeRow = {
  trade_key: string; trade_date: string | null; side: string | null; raw_type: string | null; asset: string | null; asset_name: string | null;
  quantity: number | null; price: number | null; notional_usd: number | null; fee: number | null; fee_asset: string | null;
  account_id: string | null; account_name: string | null; source: string | null;
};

const USD = /^(USD|USDC|USDT|USDT0|USDH|USDE)$/i;

/** Buy or sell, including Hyperliquid B/A and open/close directions. */
export function tradeSide(t: { side?: string | null; raw_type?: string | null; quantity?: number | null }) {
  const side = (t.side ?? "").trim();
  const raw = (t.raw_type ?? "").trim();
  if (/^(sell|s|sold|sld|a)\b/i.test(side) || /^(sell|close long|open short)\b/i.test(raw)) return "sell" as const;
  if (/^(buy|b|bought|bot)\b/i.test(side) || /^(buy|open long|close short)\b/i.test(raw)) return "buy" as const;
  if (!side && (t.quantity ?? 0) < 0) return "sell" as const;
  if (!side && (t.quantity ?? 0) > 0) return "buy" as const;
  return null;
}

function pricedInUsd(t: TradeRow) {
  const name = t.asset_name ?? "";
  const quoted = name.match(/priced in ([A-Z0-9]+)/i)?.[1];
  if (quoted && !USD.test(quoted)) return false;
  return true;
}

/**
 * Dollar amount of a trade. Quantity times price wins when both are present,
 * because a stored notional can be the share count or a non-USD quote.
 * Dust under $1 and non-USD trades are left out.
 */
export function tradeDollars(t: TradeRow) {
  if (!pricedInUsd(t)) return null;
  const qty = Math.abs(t.quantity ?? 0);
  const px = Math.abs(t.price ?? 0);
  const computed = qty > 0 && px > 0 ? qty * px : null;
  const noted = t.notional_usd == null ? null : Math.abs(t.notional_usd);
  let amount = computed ?? noted;
  if (computed != null && noted != null && noted > 0) {
    const ratio = noted / computed;
    if (ratio > 1.25 || ratio < 0.8) amount = computed;
  }
  if (amount == null || !(amount >= 1)) return null;
  return amount;
}

const dollars = (t: TradeRow) => tradeDollars(t) ?? 0;

async function allTrades(accountId?: string) {
  return sql<TradeRow>(
    `select trade_key, trade_date, side, raw_type, asset, asset_name, quantity, price, notional_usd, fee, fee_asset, account_id, account_name, source
     from trades
     where not coalesce(is_cash_sweep, false) and not coalesce(excluded, false) and ($1::varchar is null or account_id = $1)
     order by trade_date nulls last, trade_key`,
    [accountId ?? null],
  );
}

export async function listLots(symbol?: string, opts: { account_id?: string; side?: string; search?: string } = {}) {
  const trades = await allTrades(opts.account_id);
  const needle = opts.search?.trim().toLowerCase();
  const items = trades.filter((t) => {
    if (!tradeSide(t)) return false;
    if (symbol && (t.asset ?? "").toUpperCase() !== symbol.toUpperCase()) return false;
    if (opts.side && tradeSide(t) !== opts.side.toLowerCase()) return false;
    if (!needle) return true;
    return [t.asset, t.asset_name, t.account_name, t.side].some((v) => (v ?? "").toLowerCase().includes(needle));
  }).map((t) => ({
    trade_key: t.trade_key,
    date: t.trade_date,
    side: tradeSide(t) === "sell" ? "sell" : "buy",
    asset: t.asset,
    asset_name: t.asset_name,
    quantity: t.quantity == null ? null : Math.abs(t.quantity),
    price: t.price,
    amount: dollars(t) || null,
    account_id: t.account_id,
    account_name: t.account_name,
    source: t.source,
  }));
  return { symbol: symbol?.toUpperCase() ?? null, items, total: items.length };
}

function realizedFor(trades: TradeRow[]) {
  const lots = new Map<string, { qty: number; cost: number }[]>();
  let realized = 0;
  let unmatched = 0;
  for (const t of trades) {
    const qty = Math.abs(t.quantity ?? 0);
    const notional = dollars(t);
    if (!t.asset || qty === 0) continue;
    const key = `${t.account_id ?? ""}|${t.asset.toUpperCase()}`;
    const book = lots.get(key) ?? [];
    if (tradeSide(t) === "buy") {
      book.push({ qty, cost: notional + Math.abs(t.fee ?? 0) });
      lots.set(key, book);
      continue;
    }
    if (tradeSide(t) !== "sell") continue;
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
    const filled = qty - left;
    if (filled > 1e-8 && qty > 0) realized += notional * (filled / qty) - cost;
    if (left > 1e-6) unmatched += 1;
    lots.set(key, book);
  }
  return { realized: round2(realized), unmatched };
}

export async function listSecurities(accountId?: string) {
  const [holdings, accounts, trades] = await Promise.all([
    getHoldings(accountId ? { account_id: accountId } : {}),
    listAccounts(),
    allTrades(accountId),
  ]);
  const portfolio = accounts
    .filter((a) => (a.kind === "investment" || a.kind === "crypto") && (!accountId || a.account_id === accountId))
    .reduce((s, a) => s + a.balance, 0);
  const by = new Map<string, typeof holdings>();
  for (const h of holdings) {
    const key = h.asset.toUpperCase();
    by.set(key, [...(by.get(key) ?? []), h]);
  }
  const items = [...by].map(([symbol, rows]) => {
    const quantity = rows.reduce((s, h) => s + (h.quantity ?? 0), 0);
    const value = round2(rows.reduce((s, h) => s + h.value, 0));
    const cost = rows.every((h) => h.cost_basis == null) ? null : round2(rows.reduce((s, h) => s + (h.cost_basis ?? 0), 0));
    const mine = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol);
    const buys = mine.filter((t) => tradeSide(t) === "buy");
    const boughtQty = buys.reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
    const soldQty = mine.filter((t) => tradeSide(t) === "sell").reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
    const realized = realizedFor(mine);
    const history = buys.length === 0 ? "partial" : Math.abs(boughtQty - soldQty - quantity) > 0.05 ? "partial" : "complete";
    const unrealized = cost == null ? null : round2(value - cost);
    return {
      symbol,
      name: rows[0].asset_name,
      accounts: [...new Set(rows.map((h) => h.account_name).filter(Boolean))] as string[],
      quantity,
      price: rows.find((h) => h.price != null)?.price ?? null,
      avg_cost: cost != null && quantity ? round2(cost / quantity) : null,
      cost_basis: cost,
      cost_basis_source: buys.length === 0 && cost != null ? "broker" : buys.length ? "trades" : "unknown",
      value,
      unrealized,
      unrealized_pct: cost ? (value - cost) / cost : null,
      realized: realized.realized,
      realized_unmatched_sells: realized.unmatched,
      total_return: unrealized == null ? realized.realized : round2(unrealized + realized.realized),
      portfolio_weight: portfolio > 0 ? value / portfolio : 0,
      history,
      history_note: history === "partial"
        ? buys.length === 0
          ? "Cost basis from broker. No buy history in the ledger."
          : "Trade history does not cover the full position."
        : null,
    };
  }).sort((a, b) => b.value - a.value);
  return { items, portfolio_value: round2(portfolio) };
}

type Snap = { account_id: string | null; asset: string; snapshot_date: string; value: number; quantity: number | null; price: number | null };

async function snapshots(accountId?: string) {
  return sql<Snap>(
    `select account_id, asset, snapshot_date, coalesce(value_usd, 0) as value, quantity, price
     from positions_snapshots
     where ($1::varchar is null or account_id = $1) and asset is not null
     order by snapshot_date`,
    [accountId ?? null],
  );
}

/** USD value from the broker's value, or from its own price times quantity. */
export function positionUsd(value: number, quantity: number | null, price: number | null) {
  if (value > 1) return value;
  if (price != null && price > 0 && quantity != null && Math.abs(quantity) > 0) return Math.abs(quantity) * price;
  return value;
}

function openingBook(
  rows: Snap[],
  from: string,
  holdings: { asset: string; quantity: number | null }[],
  trades: TradeRow[],
  prices: Map<string, { closes: Close[] }>,
  priceFrom: string,
  to: string,
) {
  const byAccount = new Map<string, Snap[]>();
  for (const row of rows) {
    const key = row.account_id ?? "";
    byAccount.set(key, [...(byAccount.get(key) ?? []), row]);
  }
  const opening = new Map<string, { value: number; date: string; labeled: boolean; reconstructed: boolean }>();
  const tradeAfter = new Map<string, string>();
  let missingStart = false;
  for (const [account, list] of byAccount) {
    const dates = [...new Set(list.map((r) => String(r.snapshot_date).slice(0, 10)))].sort();
    const prior = [...dates].reverse().find((d) => d < from);
    if (!prior) missingStart = true;
    const first = dates.find((d) => d >= from);
    const use = prior ?? first;
    if (!use) continue;
    tradeAfter.set(account, prior ?? "");
    if (!prior) continue;
    for (const row of list.filter((r) => String(r.snapshot_date).slice(0, 10) === use)) {
      const symbol = (row.asset ?? "").toUpperCase();
      if (!symbol) continue;
      const prev = opening.get(symbol);
      opening.set(symbol, {
        value: (prev?.value ?? 0) + row.value,
        date: from,
        labeled: false,
        reconstructed: false,
      });
    }
  }
  if (missingStart || opening.size === 0) {
    const symbols = new Set(holdings.map((h) => (h.asset ?? "").toUpperCase()).filter(Boolean));
    for (const symbol of symbols) {
      if (opening.has(symbol) || CASH.test(symbol)) continue;
      const qtyNow = holdings.filter((h) => h.asset.toUpperCase() === symbol).reduce((s, h) => s + (h.quantity ?? 0), 0);
      const bought = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol && tradeSide(t) === "buy" && (t.trade_date ?? "") >= from && (t.trade_date ?? "") <= to).reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
      const sold = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol && tradeSide(t) === "sell" && (t.trade_date ?? "") >= from && (t.trade_date ?? "") <= to).reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
      const qty = qtyNow - bought + sold;
      const px = closeOn(prices.get(symbol)?.closes ?? [], priceFrom)?.close;
      if (!(qty > 0.0000001) || !px) continue;
      const value = round2(qty * px);
      const held = holdings.filter((h) => (h.asset ?? "").toUpperCase() === symbol).reduce((s, h) => s + (h.quantity ?? 0), 0);
      const snap = rows.filter((r) => (r.asset ?? "").toUpperCase() === symbol).at(-1);
      if (snap && snap.value > 0 && held > 0 && Math.abs(snap.value - held * px) / snap.value > 0.6 && bought + sold < 0.0001) continue;
      if (value < 1) continue;
      opening.set(symbol, { value, date: priceFrom, labeled: true, reconstructed: true });
    }
    for (const account of byAccount.keys()) tradeAfter.set(account, "");
    for (const [account, list] of byAccount) {
      const dates = [...new Set(list.map((r) => String(r.snapshot_date).slice(0, 10)))].sort();
      if (dates.some((d) => d < from)) continue;
      const first = dates.find((d) => d >= from);
      if (!first) continue;
      let used = false;
      for (const row of list.filter((r) => String(r.snapshot_date).slice(0, 10) === first)) {
        const symbol = (row.asset ?? "").toUpperCase();
        if (!symbol || opening.get(symbol)?.reconstructed || CASH.test(symbol)) continue;
        const prev = opening.get(symbol);
        opening.set(symbol, { value: (prev?.value ?? 0) + row.value, date: first, labeled: true, reconstructed: false });
        used = true;
      }
      if (used) tradeAfter.set(account, first);
    }
  }
  return { opening, tradeAfter };
}

function flowsFor(symbol: string, trades: TradeRow[], from: string, to: string, tradeAfter: Map<string, string>, opening: { value: number; date: string; labeled: boolean; reconstructed?: boolean } | undefined, hasBuys: boolean): Flow[] {
  const flows: Flow[] = [];
  if (opening && opening.value > 0) {
    flows.push({
      date: opening.date < from ? from : opening.date,
      amount: opening.value,
      action: "buy",
      invented: true,
      label: hasBuys
        ? `Opening value on ${opening.date < from ? from : opening.date}, from the position snapshot`
        : opening.reconstructed
          ? `Starting buy on ${opening.date}: shares held before this window, priced from the market close. Not a recorded trade.`
          : `Starting buy on ${opening.date < from ? from : opening.date}: position value, no trade history`,
    });
  }
  for (const t of trades) {
    if ((t.asset ?? "").toUpperCase() !== symbol || !t.trade_date) continue;
    const date = String(t.trade_date).slice(0, 10);
    if (date < from || date > to) continue;
    const after = tradeAfter.get(t.account_id ?? "");
    if (after && after >= from && date <= after && opening) continue;
    const side = tradeSide(t);
    const base = tradeDollars(t);
    if (!side || base == null) continue;
    const feeUsd = !t.fee_asset || USD.test(t.fee_asset) ? Math.abs(t.fee ?? 0) : 0;
    const amount = base + (side === "buy" ? feeUsd : 0);
    if (side === "buy") flows.push({ date, amount, action: "buy", invented: false, label: "Buy" });
    else flows.push({ date, amount, action: "sell", invented: false, label: "Sell" });
  }
  return flows;
}

function chainReturns(points: { date: string; value: number }[], flows: { date: string; amount: number }[]) {
  const byDay = new Map<string, number>();
  for (const f of flows) byDay.set(f.date, (byDay.get(f.date) ?? 0) + f.amount);
  const months = new Map<string, number>();
  let growth = 1;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1].value;
    if (!(prev > 0)) continue;
    const flow = byDay.get(points[i].date) ?? 0;
    const r = (points[i].value - prev - flow) / prev;
    if (!Number.isFinite(r) || r <= -1) continue;
    growth *= 1 + r;
    const month = points[i].date.slice(0, 7);
    months.set(month, (months.get(month) ?? 1) * (1 + r));
  }
  return {
    total: points.length > 1 ? growth - 1 : null,
    months: [...months].map(([month, g]) => ({ month, return: g - 1 })),
  };
}

async function portfolioPoints(from: string, to: string, accountId?: string) {
  const rows = await sql<{ account_id: string; balance_date: string; balance: number }>(
    `select h.account_id, h.balance_date, h.balance
     from balance_history h join accounts a on a.account_id = h.account_id
     left join account_profiles p on p.account_id = h.account_id
     where h.balance_date <= $1::date
       and coalesce(a.active, true)
       and ($2::varchar is null or h.account_id = $2)
       and ($2::varchar is not null or coalesce(p.kind, '') in ('investment', 'crypto')
         or a.account_type ilike '%401%' or a.account_type ilike '%ira%' or a.account_type ilike '%broker%'
         or a.account_type ilike '%crypto%')
     order by h.account_id, h.balance_date`,
    [to, accountId ?? null],
  );
  const byAccount = new Map<string, { date: string; balance: number }[]>();
  for (const row of rows) {
    const list = byAccount.get(row.account_id) ?? [];
    list.push({ date: String(row.balance_date).slice(0, 10), balance: Number(row.balance) });
    byAccount.set(row.account_id, list);
  }
  const dates = [...new Set(rows.map((r) => String(r.balance_date).slice(0, 10)).filter((d) => d >= from && d <= to))].sort();
  const points: { date: string; value: number }[] = [];
  const appearances: { date: string; amount: number }[] = [];
  const seen = new Set<string>();
  for (const date of dates) {
    let value = 0;
    let ready = true;
    for (const [account, list] of byAccount) {
      const hit = [...list].reverse().find((r) => r.date <= date);
      if (!hit) { ready = false; break; }
      value += hit.balance;
      if (!seen.has(account) && hit.date >= from) appearances.push({ date: hit.date, amount: hit.balance });
      seen.add(account);
    }
    if (ready) points.push({ date, value });
  }
  return { points, appearances };
}

async function externalFlows(from: string, to: string, accountId?: string) {
  const rows = await sql<{ flow_date: string; flow_type: string | null; amount: number | null }>(
    `select flow_date, flow_type, amount from cash_flows
     where flow_date between $1::date and $2::date and ($3::varchar is null or account_id = $3)`,
    [from, to, accountId ?? null],
  );
  return rows.filter((r) => EXTERNAL.test(r.flow_type ?? "")).map((r) => ({
    date: String(r.flow_date).slice(0, 10),
    amount: r.amount ?? 0,
  }));
}

function monthEnds(closes: Close[]) {
  const last = new Map<string, number>();
  for (const c of closes) last.set(c.date.slice(0, 7), c.close);
  const months = [...last.keys()].sort();
  return months.slice(1).flatMap((month, i) => {
    const prev = last.get(months[i])!;
    const now = last.get(month)!;
    return prev > 0 ? [{ month, return: now / prev - 1 }] : [];
  });
}

function priceReturn(closes: Close[], from: string, to: string) {
  const start = closeOn(closes, from);
  const end = closeOn(closes, to);
  if (!start || !end || !(start.close > 0) || end.date < start.date) return null;
  return end.close / start.close - 1;
}

function monthReturns(points: { date: string; value: number }[], flows: { date: string; amount: number }[]) {
  const byMonth = new Map<string, { first: number; last: number }>();
  for (const p of points) {
    const month = p.date.slice(0, 7);
    const cur = byMonth.get(month);
    if (!cur) byMonth.set(month, { first: p.value, last: p.value });
    else cur.last = p.value;
  }
  const months = [...byMonth.keys()].sort();
  return months.flatMap((month, i) => {
    const start = i === 0 ? byMonth.get(month)!.first : byMonth.get(months[i - 1])!.last;
    const end = byMonth.get(month)!.last;
    const flow = flows.filter((f) => f.date.slice(0, 7) === month).reduce((s, f) => s + f.amount, 0);
    if (!(start > 0)) return [];
    return [{ month, return: (end - start - flow) / start, flow: round2(flow) }];
  });
}

/** Holdings marked to daily closes, walking share counts back through recorded trades. */
function reconstructSeries(
  dates: string[],
  holdings: { symbol: string; quantity: number }[],
  trades: TradeRow[],
  prices: Map<string, { closes: Close[] }>,
  snaps: Snap[],
) {
  const symbols = [...new Set(holdings.map((h) => h.symbol))];
  return dates.flatMap((date) => {
    let value = 0;
    let priced = 0;
    for (const symbol of symbols) {
      const now = holdings.filter((h) => h.symbol === symbol).reduce((s, h) => s + h.quantity, 0);
      const later = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol && String(t.trade_date ?? "").slice(0, 10) > date);
      const bought = later.filter((t) => tradeSide(t) === "buy").reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
      const sold = later.filter((t) => tradeSide(t) === "sell").reduce((s, t) => s + Math.abs(t.quantity ?? 0), 0);
      const qty = now - bought + sold;
      if (!(qty > 0.0000001)) continue;
      const close = closeOn(prices.get(symbol)?.closes ?? [], date)?.close;
      if (close && close > 0) {
        value += qty * close;
        priced += 1;
        continue;
      }
      const history = snaps.filter((s) => s.asset.toUpperCase() === symbol && s.value > 0);
      const snap = history.filter((s) => String(s.snapshot_date).slice(0, 10) <= date).at(-1) ?? history[0];
      if (snap && now > 0) value += snap.value * (qty / now);
    }
    return value > 0 && priced > 0 ? [{ date, value: round2(value) }] : [];
  });
}

/** A quote is usable only when it agrees with the position's own USD value. */
export function priceAgrees(quantity: number | null, value: number, close: number | null) {
  if (close == null || !(close > 0)) return false;
  if (!(value > 0) || quantity == null || !(Math.abs(quantity) > 0)) return value > 0;
  const marked = Math.abs(quantity) * close;
  const ratio = marked / value;
  return ratio >= 0.25 && ratio <= 4;
}

export function exclusionReason(input: {
  symbol: string;
  value: number;
  quantity: number | null;
  price?: number | null;
  close: number | null;
  hasPrice: boolean;
  netWorth: number;
  startValue?: number;
  tradeUsd?: number;
  mapped?: boolean;
}) {
  const { quantity, netWorth } = input;
  const value = positionUsd(input.value, quantity, input.price ?? null);
  if (netWorth > 0 && (value > netWorth || (input.startValue ?? 0) > netWorth)) {
    return "Starting value is larger than net worth.";
  }
  const traded = input.tradeUsd ?? 0;
  const marked = input.mapped && quantity != null && input.close != null && input.close > 0
    ? Math.abs(quantity) * input.close
    : 0;
  if (!(value > 1) && !(input.startValue && input.startValue > 1) && !(traded > 1) && !(marked > 1)) {
    return "No reliable USD value. Unpriced, dust, or spam positions are left out.";
  }
  if (netWorth > 0 && marked > netWorth && !(value > 1) && !(traded > 1)) {
    return "Starting value is larger than net worth.";
  }
  return null;
}

/** Daily change with deposits, withdrawals, and a newly seen account removed. */
export function adjustedReturn(prev: number, next: number, flow: number) {
  if (!(prev > 0)) return null;
  const r = (next - prev - flow) / prev;
  return Number.isFinite(r) ? r : null;
}

export function sanityProblems(input: {
  actual: number;
  counterfactual: number | null;
  months: { month: string; return: number; flow?: number }[];
}) {
  const problems: string[] = [];
  if (input.counterfactual != null && input.actual > 0 && input.counterfactual > input.actual * 3) {
    problems.push("Portfolio counterfactual is more than 3 times actual worth.");
  }
  for (const month of input.months) {
    if (Math.abs(month.return) > 0.3 && !(Math.abs(month.flow ?? 0) > 0)) {
      problems.push(`${month.month} return is beyond 30% and no flow explains it.`);
    }
  }
  return problems;
}

function seriesCovers(points: { date: string; value: number }[], from: string, to: string) {
  if (points.length < 20) return false;
  if (points[0].date > addDaysSafe(from, 10)) return false;
  const months = new Set(points.map((p) => p.date.slice(0, 7)));
  const need = monthsBetween(from, to).length;
  return months.size >= Math.max(1, need - 1);
}

function addDaysSafe(d: string, n: number) {
  const t = Date.parse(`${d}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function forwardFill(points: { date: string; value: number }[], dates: string[]) {
  let i = 0;
  let last = points[0]?.value ?? 0;
  return dates.map((date) => {
    while (i < points.length && points[i].date <= date) last = points[i++].value;
    return { date, value: last };
  });
}

export async function getPerformance(period: Period = "2026", accountId?: string, benchmark: CompareId = "SPY") {
  const today = await getToday();
  const { from, to } = windowFor(period, today);
  const [book, trades, snaps, history, flows, bench] = await Promise.all([
    listSecurities(accountId),
    allTrades(accountId),
    snapshots(accountId),
    portfolioPoints(from, to, accountId),
    externalFlows(from, to, accountId),
    benchmarkCloses(benchmark as BenchmarkId, from, to),
  ]);
  const points = history.points;
  const accounts = await listAccounts();
  const netWorth = accounts.reduce((sum, account) => sum + Math.max(0, account.balance), 0);
  const symbols = [...new Set([
    ...book.items.map((s) => s.symbol),
    ...snaps.map((s) => (s.asset ?? "").toUpperCase()),
    ...trades.filter((t) => t.trade_date && String(t.trade_date).slice(0, 10) >= from && String(t.trade_date).slice(0, 10) <= to).map((t) => (t.asset ?? "").toUpperCase()),
  ])].filter((s) => s && !CASH.test(s));

  const priceFrom = from < "1901-01-01" ? (points[0]?.date ?? to) : from;
  const priced = await mapPool(symbols.slice(0, 200), 4, async (symbol) => {
    const security = book.items.find((s) => s.symbol === symbol);
    const snap = snaps.filter((s) => (s.asset ?? "").toUpperCase() === symbol).at(-1);
    const quantity = security?.quantity ?? snap?.quantity ?? null;
    const brokerPrice = security?.price ?? snap?.price ?? null;
    const brokerValue = positionUsd(security?.value ?? snap?.value ?? 0, quantity, brokerPrice);
    const target = brokerPrice && brokerPrice > 0 ? brokerPrice : quantity && brokerValue > 1 ? brokerValue / Math.abs(quantity) : null;
    const candidates = priceCandidates(symbol);
    let best: { symbol: string; approximated: boolean; cash: boolean; closes: Close[] } | null = null;
    let bestGap = Infinity;
    for (const candidate of candidates.symbols) {
      const got = await historicalCloses(candidate, priceFrom, to);
      const close = got.closes.at(-1)?.close;
      if (!close) continue;
      const gap = target && target > 0 ? Math.abs(close / target - 1) : 0;
      if (!best || gap < bestGap) {
        best = { symbol: candidate, approximated: candidates.approximated || candidate !== candidates.symbol, cash: false, closes: got.closes };
        bestGap = gap;
      }
      if (target && gap <= 0.25) break;
    }
    const usable = best && (target == null || bestGap <= 0.75) ? best : { symbol: candidates.symbol, approximated: candidates.approximated, cash: candidates.cash, closes: [] as Close[] };
    return [symbol, usable] as const;
  });
  const prices = new Map(priced);
  const excluded = symbols.flatMap((symbol) => {
    const security = book.items.find((s) => s.symbol === symbol);
    const snap = snaps.filter((s) => (s.asset ?? "").toUpperCase() === symbol).at(-1);
    const closes = prices.get(symbol)?.closes ?? [];
    const mine = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol && String(t.trade_date ?? "").slice(0, 10) >= from && String(t.trade_date ?? "").slice(0, 10) <= to);
    const tradeUsd = mine.reduce((sum, t) => sum + (tradeDollars(t) ?? 0), 0);
    const mapped = priceCandidates(symbol).approximated || /^(DOGE|BTC|ETH|SOL|ARB|UETH|USOL|WETH)$/i.test(symbol);
    const reason = exclusionReason({
      symbol,
      value: security?.value ?? snap?.value ?? 0,
      quantity: security?.quantity ?? snap?.quantity ?? null,
      price: security?.price ?? snap?.price ?? null,
      close: closes.at(-1)?.close ?? null,
      hasPrice: closes.length > 0,
      netWorth,
      tradeUsd,
      mapped,
    });
    return reason ? [{ symbol, reason }] : [];
  });
  const excludedSet = new Set(excluded.map((row) => row.symbol));
  const kept = symbols.filter((symbol) => !excludedSet.has(symbol));
  const heldForOpen = kept.map((symbol) => ({
    asset: symbol,
    quantity: book.items.find((s) => s.symbol === symbol)?.quantity ?? 0,
  }));
  const { opening, tradeAfter } = openingBook(snaps, from, heldForOpen, trades, prices, priceFrom, to);
  for (const [symbol, open] of opening) {
    if (netWorth > 0 && open.value > netWorth) {
      opening.delete(symbol);
      if (!excludedSet.has(symbol)) {
        excluded.push({ symbol, reason: "Starting value is larger than net worth." });
        excludedSet.add(symbol);
      }
    }
  }

  const keptHoldings = book.items.filter((s) => !excludedSet.has(s.symbol));
  const rebuilt = reconstructSeries(
    bench.map((c) => c.date).filter((d) => d >= priceFrom && d <= to),
    keptHoldings.map((s) => ({ symbol: s.symbol, quantity: s.quantity })),
    trades,
    prices,
    snaps,
  );
  const tradeFlows = trades.flatMap((t) => {
    const symbol = (t.asset ?? "").toUpperCase();
    const date = String(t.trade_date ?? "").slice(0, 10);
    const side = tradeSide(t);
    const amount = tradeDollars(t);
    if (!kept.includes(symbol) || !side || amount == null || date < priceFrom || date > to) return [];
    return [{ date, amount: side === "buy" ? amount : -amount }];
  });
  const balanceCovers = seriesCovers(points, priceFrom, to);
  const rebuiltCovers = seriesCovers(rebuilt, priceFrom, to);
  // Holdings marked to market do not jump when an account or wallet is first connected.
  const series = rebuiltCovers ? rebuilt : points;
  const seriesFlows = rebuiltCovers ? tradeFlows : [...flows, ...history.appearances];
  const covered = seriesCovers(series, priceFrom, to);
  const chained = covered ? chainReturns(series, seriesFlows) : { total: null, months: [] as { month: string; return: number }[] };
  const monthly = covered ? monthReturns(series, seriesFlows) : [];
  let twr = { total: chained.total, months: monthly.length ? monthly : chained.months };
  const method = !covered ? "unavailable" : "time_weighted";
  const note = !covered
    ? "Portfolio return is unavailable. Holdings could not be marked to daily prices for enough of this period."
    : rebuiltCovers
      ? "Time-weighted return from holdings marked to daily prices. Buys and sells are removed, and a newly connected account is not counted as a gain."
      : "Time-weighted return. Deposits, withdrawals, and the first balance of a newly connected account are removed.";
  void balanceCovers;

  const startBalance = series[0]?.value ?? points[0]?.value ?? null;
  const rows = kept.filter((symbol) => !excludedSet.has(symbol)).map((symbol) => {
    const security = book.items.find((s) => s.symbol === symbol);
    const mine = trades.filter((t) => (t.asset ?? "").toUpperCase() === symbol);
    const hasBuys = mine.some((t) => tradeSide(t) === "buy");
    const open = opening.get(symbol);
    let flow = flowsFor(symbol, trades, from, to, tradeAfter, open, hasBuys);
    const held = security?.value ?? 0;
    if (!flow.length && held >= 1) {
      const closes = prices.get(symbol)?.closes ?? [];
      const startClose = closeOn(closes, priceFrom)?.close ?? null;
      const marked = startClose && security?.quantity && priceAgrees(security.quantity, held, closes.at(-1)?.close ?? null)
        ? round2(Math.abs(security.quantity) * startClose)
        : 0;
      const amount = marked >= 1 ? marked : (security?.cost_basis && security.cost_basis > 0 ? security.cost_basis : held);
      if (amount >= 1 && !(netWorth > 0 && amount > netWorth)) {
        flow = [{
          date: priceFrom,
          amount,
          action: "buy",
          invented: true,
          label: `Starting buy on ${priceFrom}: no trade or opening snapshot was available, so the position's USD value is used. Not a recorded trade.`,
        }];
      }
    }
    const buys = flow.filter((f) => f.action === "buy" && !f.invented).reduce((s, f) => s + f.amount, 0);
    const sells = flow.filter((f) => f.action === "sell").reduce((s, f) => s + f.amount, 0);
    const end = security?.value ?? 0;
    const start = open?.value ?? flow.find((f) => f.invented)?.amount ?? 0;
    const gain = round2(end + sells - start - buys);
    const closes = prices.get(symbol)?.closes ?? [];
    const holdFrom = flow[0]?.date ?? from;
    const holdTo = end > 0 ? to : (flow.filter((f) => f.action === "sell").at(-1)?.date ?? to);
    const securityReturn = priceReturn(closes, holdFrom, holdTo);
    const benchReturn = priceReturn(bench, holdFrom, holdTo);
    const replay = replayIntoBenchmark(flow, bench, to);
    const actual = round2(end + sells);
    const excess = replay.priced ? round2(actual - replay.value) : null;
    const partial = !hasBuys || security?.history === "partial" || flow.some((f) => f.invented);
    return {
      symbol,
      name: security?.name ?? symbol,
      start_value: round2(start),
      end_value: round2(end),
      buys: round2(buys),
      sells: round2(sells),
      gain,
      holding_from: holdFrom,
      holding_to: holdTo,
      security_return: securityReturn,
      benchmark_return: benchReturn,
      excess_return: securityReturn != null && benchReturn != null ? securityReturn - benchReturn : null,
      excess_dollars: excess,
      excess_bps: excess != null && startBalance ? (excess / startBalance) * 10_000 : null,
      actual_worth: actual,
      counterfactual_worth: replay.priced ? replay.value : null,
      counterfactual_gap: excess,
      counterfactual_gap_pct: excess != null && replay.value ? excess / replay.value : null,
      history: partial ? "partial" : "complete",
      history_note: !hasBuys
        ? "Cost basis from broker. The starting value is treated as a buy and is not a recorded trade."
        : security?.history_note ?? null,
      price_note: closes.length ? (prices.get(symbol)?.approximated ? "Perpetual prices use the spot coin." : null) : "No price history for this symbol.",
      flows: flow,
      replay,
    };
  });

  const ranked = [...rows].filter((r) => r.gain != null).sort((a, b) => b.gain - a.gain);
  const leaders = [...rows].filter((r) => r.excess_dollars != null).sort((a, b) => (b.excess_dollars ?? 0) - (a.excess_dollars ?? 0));
  const dates = bench.map((c) => c.date).filter((d) => d >= priceFrom && d <= to);
  const actualLine = dates.length ? forwardFill(balanceCovers ? points : series, dates) : series;
  const counterLine = dates.map((date) => {
    const value = rows.reduce((sum, row) => {
      if (row.start_value > 0 && date < row.holding_from) return sum + row.start_value;
      const point = row.replay.timeline.find((p) => p.date === date) ?? row.replay.timeline.filter((p) => p.date <= date).at(-1);
      return sum + (point?.value ?? row.start_value);
    }, 0);
    return { date, value: round2(value) };
  });
  const cashDrag = startBalance != null && rows.length
    ? round2(startBalance - rows.reduce((s, r) => s + r.start_value, 0))
    : 0;

  const benchIds: CompareId[] = ["SPY", "VTI", "QQQ", "BTC"];
  const benchmarks = await Promise.all(benchIds.map(async (id) => {
    const closes = id === benchmark ? bench : await benchmarkCloses(id as BenchmarkId, priceFrom, to);
    const ytd = priceReturn(closes, `${to.slice(0, 4)}-01-01`, to);
    return { id, months: monthEnds(closes), ytd, available: closes.length > 1 };
  }));

  const months = monthsBetween(priceFrom, to).map((m) => m.slice(0, 7));
  const securities = rows.slice(0, 40).map((row) => {
    const closes = prices.get(row.symbol)?.closes ?? [];
    const monthly = monthEnds(closes);
    return {
      symbol: row.symbol,
      months: monthly,
      ytd: priceReturn(closes, `${to.slice(0, 4)}-01-01`, to),
      note: monthly.length ? "Price return from daily closes. Buys and sells during the month are not removed." : "Not enough price history for a monthly return.",
    };
  });

  const portfolioActual = round2(rows.reduce((s, r) => s + r.actual_worth, 0));
  const portfolioCf = bench.length ? round2(rows.reduce((s, r) => s + (r.counterfactual_worth ?? 0), 0)) : null;
  const problems = sanityProblems({ actual: portfolioActual, counterfactual: portfolioCf, months: twr.months });
  if (problems.some((p) => p.includes("30%"))) {
    twr = { total: null, months: twr.months };
  }

  return {
    period,
    from: priceFrom,
    to,
    benchmark,
    method,
    note,
    portfolio: {
      return: twr.total,
      months: twr.months,
      points: series.length,
      actual_worth: portfolioActual,
      counterfactual_worth: portfolioCf,
      gap: portfolioCf == null ? null : round2(portfolioActual - portfolioCf),
      gap_pct: portfolioCf ? (portfolioActual - portfolioCf) / portfolioCf : null,
      sentence: portfolioCf == null
        ? `No ${benchmark} prices came back, so the counterfactual is unavailable.`
        : `If these buys and sells had gone into ${benchmark}, the positions would be worth ${moneyish(portfolioCf)} instead of ${moneyish(portfolioActual)}.`,
      excluded,
      sanity: problems,
    },
    benchmarks,
    months,
    securities,
    positions: rows.map(({ flows: _flows, replay: _replay, ...row }) => row),
    contributors: ranked.slice(0, 5).map(slim),
    detractors: [...ranked].sort((a, b) => a.gain - b.gain).slice(0, 5).map(slim),
    leaders: leaders.slice(0, 5).map(slim),
    laggards: [...leaders].sort((a, b) => (a.excess_dollars ?? 0) - (b.excess_dollars ?? 0)).slice(0, 5).map(slim),
    timeline: {
      actual: actualLine,
      counterfactual: counterLine.map((p) => ({ ...p, value: round2(p.value + Math.max(0, cashDrag)) })),
      cash_held_aside: Math.max(0, cashDrag),
      note: "Actual line is the investment account balance. The counterfactual replays each position's opening value and later buys and sells into the benchmark, and keeps unallocated cash aside. A symbol with no price history stays at its opening value until a later snapshot, and that stretch is approximate.",
    },
    skipped_prices: Math.max(0, symbols.length - 200),
  };
}

export async function getCounterfactual(benchmark: CompareId = "SPY", period: Period = "2026", accountId?: string) {
  const perf = await getPerformance(period, accountId, benchmark);
  return {
    period: perf.period,
    from: perf.from,
    to: perf.to,
    benchmark: perf.benchmark,
    note: "Each recorded buy and sell is replayed into the benchmark at the same date and dollar amount. A position with no trades in the window uses its opening value as a starting buy. That opening value is not written as a trade.",
    portfolio: {
      actual_worth: perf.portfolio.actual_worth,
      counterfactual_worth: perf.portfolio.counterfactual_worth,
      gap: perf.portfolio.gap,
      gap_pct: perf.portfolio.gap_pct,
      sentence: perf.portfolio.sentence,
      excluded: perf.portfolio.excluded,
    },
    positions: perf.positions.map((row) => ({
      symbol: row.symbol,
      name: row.name,
      actual_worth: row.actual_worth,
      counterfactual_worth: row.counterfactual_worth,
      gap: row.counterfactual_gap,
      gap_pct: row.counterfactual_gap_pct,
      history: row.history,
      history_note: row.history_note,
      sentence: row.counterfactual_worth == null
        ? null
        : `If your ${row.symbol} buys had gone into ${perf.benchmark} you'd have ${moneyish(row.counterfactual_worth)} instead of ${moneyish(row.actual_worth)}.`,
    })),
    timeline: perf.timeline,
  };
}

function slim(row: { symbol: string; name: string | null; gain: number; excess_dollars: number | null; excess_bps: number | null }) {
  return { symbol: row.symbol, name: row.name, gain: row.gain, excess_dollars: row.excess_dollars, excess_bps: row.excess_bps };
}

function moneyish(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export async function getSecurity(symbol: string, period: Period = "2026", benchmark: CompareId = "SPY") {
  const today = await getToday();
  const { from, to } = windowFor(period, today);
  const [book, lots, prices, perf] = await Promise.all([
    listSecurities(),
    listLots(symbol),
    historicalCloses(symbol, from, to),
    getPerformance(period, undefined, benchmark),
  ]);
  const security = book.items.find((s) => s.symbol === symbol.toUpperCase()) ?? null;
  const position = perf.positions.find((s) => s.symbol === symbol.toUpperCase()) ?? null;
  const markers = lots.items.flatMap((lot) => {
    if (!lot.date || prices.closes.length === 0) return [];
    let index = 0;
    for (let i = 0; i < prices.closes.length; i++) if (prices.closes[i].date <= lot.date) index = i;
    if (lot.date < prices.closes[0].date) return [];
    return [{ index, side: lot.side === "sell" ? "sell" as const : "buy" as const, date: lot.date }];
  });
  const sentence = position?.counterfactual_worth == null
    ? null
    : `If your ${symbol.toUpperCase()} buys had gone into ${benchmark} you'd have ${moneyish(position.counterfactual_worth)} instead of ${moneyish(position.actual_worth)}.`;
  return {
    security,
    position,
    lots: lots.items,
    prices: prices.closes,
    price_symbol: prices.symbol,
    price_note: prices.closes.length === 0
      ? "No price history came back for this symbol."
      : prices.approximated
        ? "Perpetual prices use the spot coin and are approximate."
        : "Daily closes from a public chart, cached for 30 minutes.",
    markers,
    benchmark,
    sentence,
    period,
    from,
    to,
  };
}
