import { stableHash } from "../settings";
import { ChainError, fetchJson, reasonOf, withRetry } from "./http";
import type { Held, Section, WalletRead } from "./types";

const API = "https://api.hyperliquid.xyz/info";

type Token = { name: string; index: number };
type SpotMeta = [{ universe: { name: string; tokens: [number, number] }[]; tokens: Token[] }, { coin: string; midPx: string | null; dayNtlVlm?: string }[]];
type Balance = { coin: string; total: string; entryNtl?: string };
type PerpState = {
  marginSummary: { accountValue: string };
  assetPositions: { position: { coin: string; szi: string; unrealizedPnl: string; positionValue: string; leverage?: { value: number } } }[];
};
type Fill = {
  coin: string; px: string; sz: string; side: string; time: number; dir?: string; hash?: string; oid: number; tid: number;
  fee?: string; feeToken?: string;
};
type Lending = { tokenToState: [number, { borrow: { value: string }; supply: { value: string } }][] };
type Market = { names: Map<number, string>; prices: Map<string, number>; traded: Set<string>; pairs: Map<string, { base: string; quote: string }> };

const num = (v: unknown) => {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) throw new ChainError("an unexpected answer");
  return n;
};
const info = <T>(body: Record<string, unknown>, signal?: AbortSignal) =>
  withRetry(() => fetchJson<T>(API, { body, signal }), signal);

const shared = new Map<string, { at: number; value: Promise<unknown> }>();
export const clearHyperliquid = () => shared.clear();
/** Market-wide answers are the same for every wallet, and the server limits requests by address. */
function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = shared.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as Promise<T>;
  const value = load();
  shared.set(key, { at: Date.now(), value });
  value.catch(() => shared.delete(key));
  return value;
}

/** Dollars traded in a day below which a price says little about what a token could be sold for. */
const THIN = 1000;
const STABLE = new Set(["USDC", "USDT0", "USDH", "USDE"]);
const NAMES: Record<string, string> = {
  USDC: "USD Coin", USDT0: "Tether", USDH: "USDH", USDE: "Ethena USDe", HYPE: "Hyperliquid", UBTC: "Unit Bitcoin", UETH: "Unit Ethereum", USOL: "Unit Solana",
};

const getMarket = (signal?: AbortSignal) => cached("spot", 20_000, async (): Promise<Market> => {
  const [meta, contexts] = await info<SpotMeta>({ type: "spotMetaAndAssetCtxs" }, signal);
  const names = new Map(meta.tokens.map((t) => [t.index, t.name]));
  // The two lists have different lengths and orders, so they are matched by market name.
  const markets = new Map(contexts.map((c) => [c.coin, c]));
  const prices = new Map([["USDC", 1]]);
  const traded = new Set(["USDC"]);
  const pairs: Market["pairs"] = new Map();
  for (const { name, tokens: [base, quote] } of meta.universe) {
    const symbol = names.get(base);
    if (!symbol) continue;
    pairs.set(name, { base: symbol, quote: names.get(quote) ?? "" });
    const market = markets.get(name);
    if (names.get(quote) !== "USDC" || !Number(market?.midPx)) continue;
    prices.set(symbol, Number(market!.midPx));
    if (Number(market!.dayNtlVlm) >= THIN) traded.add(symbol);
  }
  return { names, prices, traded, pairs };
});

/** The main perp exchange, then the ones other teams run on Hyperliquid. */
const getDexes = (signal?: AbortSignal) => cached("dexes", 10 * 60_000, async () => {
  const list = await info<({ name: string } | null)[]>({ type: "perpDexs" }, signal);
  return ["", ...list.flatMap((d) => (d ? [d.name] : []))];
});
const getCollateral = (dex: string, signal?: AbortSignal) => cached(`collateral ${dex}`, 60 * 60_000, async () =>
  (await info<{ collateralToken?: number }>({ type: "meta", dex }, signal)).collateralToken ?? 0);

/**
 * Spot tokens, lent tokens, perp collateral and open perp positions, adding up to what
 * Hyperliquid reports as the account's value.
 *
 * Where the collateral sits depends on the account. A unified or portfolio margin
 * account keeps it in the spot balances, which already include open profit and loss, so
 * the perp account value must not be added on top. Any other account has it apart.
 * Either way the open profit or loss is taken out of the collateral and shown on the
 * position it belongs to.
 */
async function readBalances(user: string, signal?: AbortSignal): Promise<Held[]> {
  const [mode, spot, lending, market, dexes] = await Promise.all([
    info<string | null>({ type: "userAbstraction", user }, signal),
    info<{ balances: Balance[] }>({ type: "spotClearinghouseState", user }, signal),
    info<Lending>({ type: "borrowLendUserState", user }, signal),
    getMarket(signal), getDexes(signal),
  ]);
  const unified = mode === "unifiedAccount" || mode === "portfolioMargin";
  const states = await Promise.all(dexes.map(async (dex) => ({
    dex, state: await info<PerpState>({ type: "clearinghouseState", user, ...(dex ? { dex } : {}) }, signal),
  })));

  const held = new Map<string, Held>();
  for (const b of spot.balances) {
    const quantity = num(b.total);
    const price = market.prices.get(b.coin) ?? null;
    const spent = Number(b.entryNtl ?? 0);
    // Nearly every account is sent tokens that hardly trade, some with absurd prices. They count only if bought.
    if (quantity === 0 || (!market.traded.has(b.coin) && !(spent > 0))) continue;
    held.set(b.coin, {
      asset: b.coin, name: NAMES[b.coin] ?? `${b.coin} token`, quantity, price,
      cost: spent > 0 && price !== null && !STABLE.has(b.coin) ? spent : null,
    });
  }

  const add = (token: string, quantity: number, note: string) => {
    if (quantity === 0) return;
    held.set(token, {
      asset: token, name: `${NAMES[token] ?? token}, including ${note}`, quantity: (held.get(token)?.quantity ?? 0) + quantity,
      price: market.prices.get(token) ?? (STABLE.has(token) ? 1 : null), cost: null,
    });
  };
  // Portfolio margin already counts lent and borrowed tokens in the spot balances.
  if (mode !== "portfolioMargin") {
    for (const [index, { supply, borrow }] of lending.tokenToState) {
      const token = market.names.get(index);
      if (token) add(token, num(supply.value) - num(borrow.value), "what is lent");
    }
  }

  const positions: Held[] = [];
  for (const { dex, state } of states) {
    const account = num(state.marginSummary.accountValue);
    if (account === 0 && state.assetPositions.length === 0) continue;
    const token = market.names.get(dex ? await getCollateral(dex, signal) : 0) ?? "USDC";
    const price = market.prices.get(token) ?? 1;
    let open = 0;
    for (const { position: p } of state.assetPositions) {
      const size = num(p.szi);
      if (size === 0) continue;
      const pnl = num(p.unrealizedPnl);
      open += pnl;
      positions.push({
        asset: `${p.coin}-PERP`, quantity: size, price: (num(p.positionValue) / Math.abs(size)) * price, value: pnl * price, cost: 0, perp: true,
        name: `${p.leverage ? `${p.leverage.value}x ` : ""}${size > 0 ? "long" : "short"}, value is open profit or loss`,
      });
    }
    add(token, (unified ? 0 : account) - open, "perp collateral");
  }
  return [...held.values(), ...positions];
}

async function readStaking(user: string, signal?: AbortSignal): Promise<Held[]> {
  const [s, market] = await Promise.all([
    info<{ delegated: string; undelegated: string; totalPendingWithdrawal: string }>({ type: "delegatorSummary", user }, signal),
    getMarket(signal).catch(() => null),
  ]);
  const quantity = num(s.delegated) + num(s.undelegated) + num(s.totalPendingWithdrawal);
  return quantity > 0
    ? [{ asset: "HYPE-STAKED", name: "Staked HYPE", quantity, price: market?.prices.get("HYPE") ?? null, price_id: "hyperliquid" }]
    : [];
}

async function readVaults(user: string, signal?: AbortSignal): Promise<Held[]> {
  const vaults = await info<{ equity: string }[]>({ type: "userVaultEquities", user }, signal);
  const quantity = vaults.reduce((sum, v) => sum + num(v.equity), 0);
  return quantity > 0 ? [{ asset: "HL-VAULTS", name: "Hyperliquid vault deposits", quantity, price: 1 }] : [];
}

/** The newest fills, at most 2,000, which is all this request returns. */
async function readTrades(user: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const [fills, market] = await Promise.all([info<Fill[]>({ type: "userFills", user }, signal), getMarket(signal)]);
  return fills.map((f) => {
    const pair = market.pairs.get(f.coin);
    // Spot markets are "@107" or "PURR/USDC". Anything else is a perp.
    const spot = pair !== undefined || f.coin.startsWith("@") || f.coin.includes("/");
    const [px, sz] = [num(f.px), num(f.sz)];
    const dollars = !spot || !pair || STABLE.has(pair.quote);
    const at = new Date(f.time).toISOString();
    return {
      trade_key: stableHash("hyperliquid", user, f.tid, f.oid),
      trade_date: at.slice(0, 10), trade_ts_utc: at.replace("T", " ").replace("Z", ""),
      asset: spot ? (pair?.base ?? f.coin) : `${f.coin}-PERP`,
      asset_name: spot && pair && !dollars ? `priced in ${pair.quote}` : null,
      asset_class: spot ? "Crypto" : "Perps",
      side: f.side === "B" ? "buy" : "sell", quantity: sz, price: px, notional_usd: dollars ? px * sz : null,
      fee: f.fee === undefined ? null : num(f.fee), fee_asset: f.feeToken ?? "USDC", order_id: String(f.oid),
      tx_hash: f.hash && !/^0x0*$/.test(f.hash) ? f.hash : null, raw_type: f.dir ?? null, is_cash_sweep: false,
    };
  });
}

const STABLE_USD = new Set(["USDC", "USDH", "USDT", "USDT0", "USDE"]);
const SPOT_ALIAS: Record<string, string> = { BTC: "UBTC", ETH: "UETH", SOL: "USOL" };
let spotCache: { at: number; prices: Map<string, number> } | null = null;

async function spotPrices(signal?: AbortSignal) {
  if (spotCache && Date.now() - spotCache.at < 20_000) return spotCache.prices;
  const [meta, contexts] = await info<SpotMeta>({ type: "spotMetaAndAssetCtxs" }, signal);
  const names = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const markets = new Map(contexts.map((c) => [c.coin, c]));
  const best = new Map<string, { price: number; volume: number }>();
  for (const { name, tokens: [base, quote] } of meta.universe) {
    const symbol = names.get(base);
    if (!symbol || names.get(quote) !== "USDC") continue;
    const market = markets.get(name);
    const price = Number(market?.midPx);
    const volume = Number(market?.dayNtlVlm ?? 0);
    if (!(price > 0)) continue;
    const prev = best.get(symbol);
    if (!prev || volume > prev.volume) best.set(symbol, { price, volume });
  }
  const prices = new Map([...best].map(([symbol, row]) => [symbol, row.price]));
  spotCache = { at: Date.now(), prices };
  return prices;
}

/** USD price from the USDC spot market with the most volume. Stablecoins are $1. */
export async function hyperliquidUsdPrice(asset: string, signal?: AbortSignal) {
  const symbol = asset.toUpperCase().replace(/-PERP$/, "");
  if (STABLE_USD.has(symbol)) return 1;
  const prices = await spotPrices(signal);
  return prices.get(symbol) ?? prices.get(SPOT_ALIAS[symbol] ?? "") ?? null;
}

export async function readHyperliquid(user: string, signal?: AbortSignal): Promise<WalletRead> {
  const section = async (key: string, label: string, read: () => Promise<Held[]>): Promise<Section> => {
    try {
      return { key, label, holdings: await read() };
    } catch (error) {
      return { key, label, error: reasonOf(error) };
    }
  };
  const warnings: string[] = [];
  const [balances, staking, vaults, trades] = await Promise.all([
    section("balances", "Spot and perps", () => readBalances(user, signal)),
    section("staking", "Staking", () => readStaking(user, signal)),
    section("vaults", "Vaults", () => readVaults(user, signal)),
    readTrades(user, signal).catch((error: unknown) => {
      warnings.push(`Trades did not load: ${reasonOf(error)}`);
      return [];
    }),
  ]);
  return { sections: [balances, staking, vaults], trades, warnings };
}
