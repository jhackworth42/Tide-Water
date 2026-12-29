import { sql, withTx, type Query } from "./db";

const ASSET_ALIAS: Record<string, string> = { UBTC: "BTC", USOL: "SOL", UETH: "ETH" };

export type TradeMatch = {
  trade_key: string;
  source: string | null;
  trade_ts_utc: string | null;
  asset: string | null;
  side: string | null;
  quantity: number | null;
  price: number | null;
  notional_usd: number | null;
  order_id: string | null;
  tx_hash: string | null;
};

export function normalizeAsset(asset: string | null | undefined) {
  const raw = (asset ?? "").trim().toUpperCase().replace(/-PERP$/, "");
  return ASSET_ALIAS[raw] ?? raw;
}

function stamp(value: string | null) {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const ms = Date.parse(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function close(a: number | null, b: number | null) {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) <= Math.max(1e-8, Math.abs(a) * 1e-9, Math.abs(b) * 1e-9);
}

function present(value: string | null | undefined) {
  const text = value?.trim();
  return text ? text : null;
}

/** Same fill from the wallet copy and the Hyperliquid copy. */
export function sameFill(canonical: TradeMatch, wallet: TradeMatch) {
  const left = stamp(canonical.trade_ts_utc);
  const right = stamp(wallet.trade_ts_utc);
  if (left == null || right == null || Math.abs(left - right) > 1000) return false;
  if ((canonical.side ?? "").toLowerCase() !== (wallet.side ?? "").toLowerCase()) return false;
  if (normalizeAsset(canonical.asset) !== normalizeAsset(wallet.asset)) return false;
  if (!close(canonical.quantity, wallet.quantity) || !close(canonical.price, wallet.price)) return false;
  if (canonical.notional_usd != null && wallet.notional_usd != null && !close(canonical.notional_usd, wallet.notional_usd)) return false;
  const order = present(canonical.order_id);
  const walletOrder = present(wallet.order_id);
  if (order && walletOrder && order !== walletOrder) return false;
  const hash = present(canonical.tx_hash);
  const walletHash = present(wallet.tx_hash);
  if (hash && walletHash && hash.toLowerCase() !== walletHash.toLowerCase()) return false;
  return true;
}

/**
 * One wallet row per Hyperliquid row. Identical fills inside one source stay,
 * because each canonical row claims at most one wallet row.
 */
export function pairCrossSource(canonical: TradeMatch[], wallet: TradeMatch[]) {
  const open = [...wallet].sort((a, b) => a.trade_key.localeCompare(b.trade_key));
  const used = new Set<string>();
  const pairs: { keep: string; drop: string }[] = [];
  const ordered = [...canonical].sort((a, b) => (a.trade_ts_utc ?? "").localeCompare(b.trade_ts_utc ?? "") || a.trade_key.localeCompare(b.trade_key));
  for (const row of ordered) {
    const index = open.findIndex((candidate) => !used.has(candidate.trade_key) && sameFill(row, candidate));
    if (index < 0) continue;
    const match = open[index];
    used.add(match.trade_key);
    pairs.push({ keep: row.trade_key, drop: match.trade_key });
  }
  return pairs;
}

const SELECT = `select trade_key, source, trade_ts_utc::text as trade_ts_utc, asset, side, quantity, price, notional_usd, order_id, tx_hash
  from trades where not coalesce(excluded, false)`;

export async function dedupeHyperliquidTrades(q: Query = sql) {
  const canonical = await q<TradeMatch>(`${SELECT} and source = 'hyperliquid'`);
  const wallet = await q<TradeMatch>(`${SELECT} and source = 'wallet'`);
  const pairs = pairCrossSource(canonical, wallet);
  for (const pair of pairs) {
    await q(
      `update trades set excluded = true, excluded_reason = 'hyperliquid_cross_source_duplicate', excluded_match = $2
       where trade_key = $1 and source = 'wallet' and not coalesce(excluded, false)`,
      [pair.drop, pair.keep],
    );
  }
  return { dropped: pairs.length };
}

export async function ensureHyperliquidDedupe() {
  await withTx(async (q) => {
    await q("select pg_advisory_xact_lock(7272742)");
    await dedupeHyperliquidTrades(q);
  });
}

/** True when this address already has the canonical Hyperliquid account or trades. */
export async function hasHyperliquidConnector(address: string, q: Query = sql) {
  const needle = address.trim().toLowerCase();
  if (!needle) return false;
  const rows = await q<{ n: number }>(
    `select count(*) as n from (
       select 1 from accounts where lower(account_id) = $1 or (source = 'hyperliquid' and position($2 in lower(account_id)) > 0)
       union all
       select 1 from trades where source = 'hyperliquid' and not coalesce(excluded, false)
         and (lower(account_id) = $1 or position($2 in lower(coalesce(account_id, ''))) > 0)
     ) found`,
    [`hyperliquid:${needle}`, needle],
  );
  return (rows[0]?.n ?? 0) > 0;
}
