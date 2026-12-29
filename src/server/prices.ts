const cache = new Map<string, { at: number; closes: Close[] }>();
const CRYPTO = new Set([
  "BTC", "ETH", "SOL", "USDC", "USDT", "DOGE", "ADA", "AVAX", "MATIC", "LINK", "DOT", "XRP", "LTC",
  "ZEC", "HYPE", "BCH", "XLM", "ATOM", "UNI", "AAVE", "SHIB", "XTZ", "ALGO", "FIL", "NEAR", "APT",
]);
const CASH = new Set(["CASH", "USD", "USDC", "USDT", "USDH", "USDT0", "USDE"]);
/** Wrapped or bridged coins that should use the underlying coin's USD price. */
const ALIAS: Record<string, string> = { WETH: "ETH", UETH: "ETH", USOL: "SOL", WBTC: "BTC", CBBTC: "BTC" };
/** Tickers whose plain Yahoo symbol is a different asset. */
const CRYPTO_QUOTE: Record<string, string[]> = {
  ARB: ["ARB11841-USD", "ARB-USD"],
  POL: ["POL28321-USD"],
};

export type Close = { date: string; close: number };

/** Yahoo symbol for a ledger ticker. Perps use the spot coin and are labeled as an approximation. */
export function priceSymbol(asset: string, crypto = false) {
  const raw = asset.toUpperCase();
  if (raw.endsWith("-USD") && !ALIAS[raw.replace(/-USD$/, "")]) return { symbol: raw, approximated: false, cash: false };
  const stripped = raw.replace(/-PERP$/, "").replace(/-USD$/, "");
  const base = ALIAS[stripped] ?? (stripped === "ARB" ? "ARB11841" : stripped);
  if (CASH.has(base)) return { symbol: base, approximated: false, cash: true };
  if (crypto || CRYPTO.has(base) || raw.endsWith("-PERP") || ALIAS[stripped] || stripped === "ARB") {
    return { symbol: `${base}-USD`, approximated: raw.endsWith("-PERP") || Boolean(ALIAS[stripped]), cash: false };
  }
  return { symbol: base.replace(".", "-"), approximated: false, cash: false };
}

/** Quotes to try when a ticker can mean more than one asset. The position's own price picks the match. */
export function priceCandidates(asset: string) {
  const raw = asset.toUpperCase();
  const primary = priceSymbol(raw);
  const extra = CRYPTO_QUOTE[raw] ?? [];
  const symbols = [primary.symbol, ...extra, raw.endsWith("-USD") || primary.cash ? "" : `${raw}-USD`];
  return { ...primary, symbols: [...new Set(symbols.filter(Boolean))] };
}

async function yahoo(symbol: string, from: string, to: string): Promise<Close[]> {
  const period1 = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000);
  const period2 = Math.floor(Date.parse(`${to}T00:00:00Z`) / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d`;
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Tidewater/1.0)" },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!res.ok) return [];
  const body = await res.json() as { chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } };
  const result = body.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  return stamps.flatMap((stamp, i) => {
    const close = closes[i];
    if (close == null || !Number.isFinite(close)) return [];
    return [{ date: new Date(stamp * 1000).toISOString().slice(0, 10), close }];
  });
}

/** Daily closes from Yahoo's public chart. Failures return an empty list. Cached for 30 minutes. */
export async function historicalCloses(asset: string, from: string, to: string, opts: { crypto?: boolean } = {}) {
  const mapped = priceSymbol(asset, opts.crypto);
  if (mapped.cash) return { ...mapped, closes: [] as Close[] };
  const key = `${mapped.symbol}|${from}|${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60_000) return { ...mapped, closes: hit.closes };
  try {
    const closes = await yahoo(mapped.symbol, from, to);
    cache.set(key, { at: Date.now(), closes });
    return { ...mapped, closes };
  } catch {
    return { ...mapped, closes: [] as Close[] };
  }
}

/** Last close on or before `date`. Uses the next close when the series starts later. */
export function closeOn(closes: Close[], date: string) {
  let found: Close | null = null;
  for (const row of closes) {
    if (row.date <= date) found = row;
    else break;
  }
  return found ?? closes.find((row) => row.date >= date) ?? null;
}

export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}
