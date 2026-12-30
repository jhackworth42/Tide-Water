import { addDays, diffDays } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { sql } from "./db";
import { closeOn, historicalCloses, mapPool } from "./prices";
import { importedLots } from "./lot-import";
import { beforeHistoryLabel, residualLot } from "./residual-lot";
import { washSaleUntil } from "./tlh-wash";
import { getToday, round2 } from "./settings";

export const TLH_METHODS = ["fifo", "hifo", "specific"] as const;
export type TlhMethod = (typeof TLH_METHODS)[number];

export type TlhTrade = {
  id: string;
  account_id: string;
  asset: string;
  date: string;
  side: "buy" | "sell";
  quantity: number;
  cost: number;
  lot_id?: string | null;
  reinvested?: boolean;
  recurring?: boolean;
};

export type OpenLot = {
  id: string;
  account_id: string;
  asset: string;
  acquired: string;
  quantity: number;
  cost: number;
};

const RETIREMENT = /\b(ira|roth|401\s*\(?k\)?|403\s*b|457|hsa|pension)\b/i;
const CRYPTO = /^(BTC|ETH|SOL|USDC|USDT|DOGE|ADA|AVAX|LINK|DOT|XRP|ZEC|HYPE|AAVE)$/i;

/** Similar funds. A swap between these is not treated as safe. */
export const SIMILAR_INDEX: Record<string, string[]> = {
  VTI: ["SCHB", "ITOT"],
  SCHB: ["VTI", "ITOT"],
  ITOT: ["VTI", "SCHB"],
  VOO: ["SPY", "IVV"],
  SPY: ["VOO", "IVV"],
  QQQ: ["QQQM"],
  QQQM: ["QQQ"],
  VXUS: ["IXUS"],
};

export const COVERAGE = [
  "Robinhood individual trades since 2026-07-10",
  "Fidelity trades since 2025-10-20",
  "Hyperliquid trade history is complete",
  "Coinbase, Kraken and E*TRADE have no trade history in this ledger",
];

export function isTaxableAccount(account: { account_type?: string | null; name?: string | null; account_name?: string | null }) {
  return !RETIREMENT.test(`${account.account_type ?? ""} ${account.name ?? ""} ${account.account_name ?? ""}`);
}

function longTermOn(acquired: string) {
  const [year, month, day] = acquired.split("-").map(Number);
  const next = new Date(Date.UTC(year + 1, month - 1, day));
  if (next.getUTCMonth() !== month - 1) next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

export function holdingPeriod(acquired: string, asOf: string) {
  const anniversary = longTermOn(acquired);
  const longTerm = asOf > anniversary;
  return {
    term: longTerm ? "long" as const : "short" as const,
    days_held: diffDays(acquired, asOf),
    days_to_long_term: longTerm ? 0 : Math.max(0, diffDays(asOf, addDays(anniversary, 1))),
  };
}

function unitCost(lot: OpenLot) {
  return lot.quantity > 0 ? lot.cost / lot.quantity : 0;
}

/** Open lots after trades on or before asOf. Specific-ID uses lot_id when a sell names one. */
export function reconstructLots(trades: TlhTrade[], method: TlhMethod, asOf: string): OpenLot[] {
  const books = new Map<string, OpenLot[]>();
  const ordered = trades.filter((trade) => trade.date <= asOf && trade.quantity > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const trade of ordered) {
    const key = `${trade.account_id}|${trade.asset.toUpperCase()}`;
    const book = books.get(key) ?? [];
    if (trade.side === "buy") {
      book.push({ id: trade.id, account_id: trade.account_id, asset: trade.asset.toUpperCase(), acquired: trade.date, quantity: trade.quantity, cost: trade.cost });
      books.set(key, book);
      continue;
    }
    let left = trade.quantity;
    const pick = () => {
      if (method === "specific" && trade.lot_id) {
        const named = book.findIndex((lot) => lot.id === trade.lot_id);
        if (named >= 0) return named;
      }
      if (method === "hifo") {
        let best = 0;
        for (let i = 1; i < book.length; i++) if (unitCost(book[i]) > unitCost(book[best])) best = i;
        return best;
      }
      return 0;
    };
    while (left > 1e-8 && book.length) {
      const index = pick();
      const lot = book[index];
      const take = Math.min(left, lot.quantity);
      const portion = take / lot.quantity;
      lot.quantity -= take;
      lot.cost -= lot.cost * portion;
      left -= take;
      if (lot.quantity <= 1e-8) book.splice(index, 1);
    }
    books.set(key, book);
  }
  return [...books.values()].flat().filter((lot) => lot.quantity > 1e-8);
}

/** Marginal tax effect of harvesting. An offset already used by realized losses is not credited to the harvest. */
export function harvestSavings(input: {
  realized: number;
  harvestSt: number;
  harvestLt: number;
  stRate: number;
  ltRate: number;
  stateRate: number;
}) {
  let gainLeft = Math.max(0, input.realized);
  let st = input.harvestSt;
  let lt = input.harvestLt;
  let saved = 0;
  const stGain = Math.min(st, gainLeft);
  saved += stGain * (input.stRate + input.stateRate);
  st -= stGain;
  gainLeft -= stGain;
  const ltGain = Math.min(lt, gainLeft);
  saved += ltGain * (input.ltRate + input.stateRate);
  lt -= ltGain;

  const existingLoss = Math.max(0, -input.realized);
  let room = Math.max(0, 3000 - Math.min(3000, existingLoss));
  const stOffset = Math.min(st, room);
  saved += stOffset * (input.stRate + input.stateRate);
  st -= stOffset;
  room -= stOffset;
  const ltOffset = Math.min(lt, room);
  saved += ltOffset * (input.ltRate + input.stateRate);
  lt -= ltOffset;

  return {
    estimated_tax_saved_this_year: round2(saved),
    carryforward_added: round2(st + lt),
    offset_already_used: existingLoss >= 3000,
  };
}

export function washSaleBuys(trades: TlhTrade[], asset: string, asOf: string) {
  const start = addDays(asOf, -30);
  const end = addDays(asOf, 30);
  return trades.filter((trade) => trade.side === "buy" && trade.asset.toUpperCase() === asset.toUpperCase() && trade.date >= start && trade.date <= end);
}


export type HarvestOptions = {
  asOf?: string;
  method?: TlhMethod;
  thresholdUsd?: number;
  thresholdPct?: number;
  stRate?: number;
  ltRate?: number;
  stateRate?: number;
  cryptoWashSale?: boolean;
};

export async function getTaxHarvest(opts: HarvestOptions = {}) {
  const today = await getToday();
  const asOf = opts.asOf ?? today;
  const method = opts.method ?? "fifo";
  const thresholdUsd = opts.thresholdUsd ?? 100;
  const thresholdPct = opts.thresholdPct ?? 0.05;
  const stRate = opts.stRate ?? 0.35;
  const ltRate = opts.ltRate ?? 0.15;
  const stateRate = opts.stateRate ?? 0.0495;
  const cryptoWash = opts.cryptoWashSale ?? false;

  const accounts = await listAccounts({ include_inactive: true });
  const byId = new Map(accounts.map((account) => [account.account_id, account]));
  const tradeRows = await sql<{ trade_key: string; account_id: string | null; asset: string | null; trade_date: string | null; side: string | null; quantity: number | null; notional_usd: number | null; price: number | null; fee: number | null; raw_type: string | null }>(
    `select trade_key, account_id, asset, trade_date::text as trade_date, side, quantity, notional_usd, price, fee, raw_type
     from trades where not coalesce(excluded, false) and not coalesce(is_cash_sweep, false) and trade_date <= $1
     order by trade_date, trade_key`,
    [addDays(asOf, 30)],
  );
  const trades: TlhTrade[] = tradeRows.flatMap((row) => {
    if (!row.account_id || !row.asset || !row.trade_date || !row.quantity) return [];
    const side = /^sell/i.test(row.side ?? "") ? "sell" as const : /^buy/i.test(row.side ?? "") ? "buy" as const : null;
    if (!side) return [];
    const quantity = Math.abs(row.quantity);
    const cost = Math.abs(row.notional_usd ?? quantity * (row.price ?? 0)) + Math.abs(row.fee ?? 0);
    const raw = row.raw_type ?? "";
    return [{ id: row.trade_key, account_id: row.account_id, asset: row.asset, date: row.trade_date.slice(0, 10), side, quantity, cost, reinvested: /reinvest|dividend/i.test(raw), recurring: /recurring|automatic/i.test(raw) }];
  });

  const positions = await sql<{ account_id: string; asset: string; quantity: number | null; price: number | null; value_usd: number | null; cost_basis_usd: number | null; asset_name: string | null }>(
    `select p.account_id, p.asset, p.quantity, p.price, p.value_usd, p.cost_basis_usd, p.asset_name
     from positions_snapshots p
     join (select account_id, max(snapshot_date) as d from positions_snapshots where snapshot_date <= $1 group by account_id) l
       on l.account_id = p.account_id and l.d = p.snapshot_date`,
    [asOf],
  );

  const reconstructed = reconstructLots(trades.filter((trade) => trade.date <= asOf), method, asOf);
  const symbols = [...new Set([...reconstructed.map((lot) => lot.asset), ...positions.map((row) => row.asset.toUpperCase())])];
  const prices = new Map<string, number>();
  await mapPool(symbols, 4, async (symbol) => {
    const crypto = CRYPTO.test(symbol);
    const from = addDays(asOf, -10);
    const { closes, cash } = await historicalCloses(symbol, from, asOf, { crypto });
    const close = cash ? 1 : closeOn(closes, asOf)?.close;
    if (close && close > 0) prices.set(symbol, close);
  });

  const lots = [];
  const partialAccounts = new Set<string>();
  for (const position of positions) {
    const account = byId.get(position.account_id);
    if (!account || !account.include_in_net_worth || !isTaxableAccount(account)) continue;
    const asset = position.asset.toUpperCase();
    if (asset === "UNRECONCILED") continue;
    const imported = await importedLots(position.account_id, asset);
    const importedQty = imported.reduce((sum, lot) => sum + lot.quantity, 0);
    const held = position.quantity ?? 0;
    const useImport = imported.length > 0 && held > 0 && Math.abs(importedQty - held) / Math.max(held, importedQty) < 0.05;
    const mine = useImport
      ? imported.map((lot, index) => ({ id: `${position.account_id}|${asset}|import|${index}`, account_id: position.account_id, asset, acquired: lot.acquired ?? asOf, quantity: lot.quantity, cost: lot.cost ?? 0 }))
      : reconstructed.filter((lot) => lot.account_id === position.account_id && lot.asset === asset);
    const price = prices.get(asset) ?? (asOf === today ? position.price : null);
    if (price == null || !(held > 0)) continue;
    for (const lot of mine) {
      const value = round2(lot.quantity * price);
      const period = holdingPeriod(lot.acquired, asOf);
      lots.push({
        id: lot.id,
        account_id: lot.account_id,
        account_name: account.name,
        asset,
        acquired: lot.acquired,
        label: null as string | null,
        quantity: lot.quantity,
        cost: round2(lot.cost),
        price,
        value,
        gain: round2(value - lot.cost),
        gain_pct: lot.cost ? (value - lot.cost) / lot.cost : null,
        term: period.term,
        days_held: period.days_held,
        days_to_long_term: period.days_to_long_term,
        basis_source: "lots" as const,
        confidence: "high" as const,
      });
    }
    const residual = useImport ? null : residualLot(held, position.cost_basis_usd, mine);
    if (residual) {
      partialAccounts.add(account.name);
      const historyStart = mine.map((lot) => lot.acquired).sort()[0] ?? null;
      const value = round2(residual.quantity * price);
      lots.push({
        id: `${position.account_id}|${asset}|before-history`,
        account_id: position.account_id,
        account_name: account.name,
        asset,
        acquired: null,
        label: beforeHistoryLabel(historyStart),
        quantity: residual.quantity,
        cost: residual.cost ?? 0,
        price,
        value,
        gain: residual.basis_unknown || residual.cost == null ? null : round2(value - residual.cost),
        gain_pct: residual.cost ? (value - residual.cost) / residual.cost : null,
        term: "unknown" as const,
        days_held: null,
        days_to_long_term: null,
        basis_source: "aggregate" as const,
        confidence: "low" as const,
      });
    }
  }

  const yearStart = `${asOf.slice(0, 4)}-01-01`;
  let realized = 0;
  const sales = trades.filter((trade) => {
    const account = byId.get(trade.account_id);
    return trade.side === "sell" && trade.date >= yearStart && trade.date <= asOf && Boolean(account?.include_in_net_worth) && isTaxableAccount(account ?? {});
  });
  for (const sale of sales) {
    const prior = trades.filter((trade) => trade.date < sale.date || (trade.date === sale.date && trade.id < sale.id));
    const open = reconstructLots(prior, method, sale.date).filter((lot) => lot.account_id === sale.account_id && lot.asset === sale.asset.toUpperCase());
    let left = sale.quantity;
    let basis = 0;
    const ordered = method === "hifo" ? [...open].sort((a, b) => (b.cost / b.quantity) - (a.cost / a.quantity)) : open;
    for (const lot of ordered) {
      if (left <= 1e-8) break;
      const take = Math.min(left, lot.quantity);
      basis += (lot.cost / lot.quantity) * take;
      left -= take;
    }
    if (left < sale.quantity) realized += sale.cost * ((sale.quantity - left) / sale.quantity) - basis;
  }
  realized = round2(realized);

  const losingByPosition = new Map<string, number>();
  for (const lot of lots) {
    if (lot.gain == null || lot.gain >= 0) continue;
    const key = `${lot.account_id}|${lot.asset}`;
    losingByPosition.set(key, (losingByPosition.get(key) ?? 0) + -lot.gain);
  }
  const candidates = lots.filter((lot) => {
    if (lot.gain == null || lot.gain >= 0) return false;
    const loss = -lot.gain;
    const pct = lot.cost ? loss / lot.cost : 0;
    const group = losingByPosition.get(`${lot.account_id}|${lot.asset}`) ?? 0;
    return loss >= thresholdUsd || pct >= thresholdPct || group >= thresholdUsd;
  }).sort((a, b) => (a.gain ?? 0) - (b.gain ?? 0));

  const detailed = candidates.map((lot) => {
    const crypto = CRYPTO.test(lot.asset);
    const buys = crypto && !cryptoWash ? [] : washSaleBuys(trades, lot.asset, asOf);
    const washUntil = washSaleUntil(buys);
    const similar = SIMILAR_INDEX[lot.asset] ?? [];
    return {
      ...lot,
      wash_sale: buys.length > 0,
      wash_sale_until: washUntil,
      wash_sale_buys: buys.map((buy) => ({
        account_id: buy.account_id,
        account_name: byId.get(buy.account_id)?.name ?? buy.account_id,
        date: buy.date,
        reinvested: Boolean(buy.reinvested),
        recurring: Boolean(buy.recurring),
      })),
      replacement: similar.length ? { symbols: similar, note: "similar index, check" } : null,
    };
  });

  const harvestSt = round2(detailed.filter((lot) => lot.term === "short" || lot.term === "unknown").reduce((sum, lot) => sum + Math.max(0, -(lot.gain ?? 0)), 0));
  const harvestLt = round2(detailed.filter((lot) => lot.term === "long").reduce((sum, lot) => sum + Math.max(0, -(lot.gain ?? 0)), 0));
  const savings = harvestSavings({ realized, harvestSt, harvestLt, stRate, ltRate, stateRate });

  return {
    as_of: asOf,
    method,
    disclaimer: "estimate, not tax advice",
    rates: { short_term: stRate, long_term: ltRate, state: stateRate, state_name: "Illinois" },
    crypto_wash_sale_rule: cryptoWash,
    crypto_note: cryptoWash ? "Crypto wash-sale checks are on." : "Crypto wash-sale checks are off. The rules may change.",
    coverage: COVERAGE,
    specific_shares_note: "Selling specific lots requires choosing specific shares at the broker. Fidelity's default is FIFO.",
    realized_ytd: realized,
    harvestable_short_term: harvestSt,
    harvestable_long_term: harvestLt,
    ordinary_offset: Math.min(3000, Math.max(0, -realized)),
    estimated_tax_saved: savings.estimated_tax_saved_this_year,
    estimated_tax_saved_this_year: savings.estimated_tax_saved_this_year,
    carryforward_added: savings.carryforward_added,
    offset_already_used: savings.offset_already_used,
    partial_accounts: [...partialAccounts],
    candidates: detailed,
    lots,
  };
}
