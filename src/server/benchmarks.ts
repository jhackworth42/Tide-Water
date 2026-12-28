import { fetchJson } from "./chain/http";

/** Copilot's benchmark list, mapped to symbols a public chart can price. */
export const BENCHMARKS = [
  { id: "VOO", label: "S&P 500", symbol: "VOO" },
  { id: "VTI", label: "Total stock market", symbol: "VTI" },
  { id: "VXUS", label: "International stock", symbol: "VXUS" },
  { id: "BND", label: "Total bond market", symbol: "BND" },
  { id: "EEM", label: "Emerging markets", symbol: "EEM" },
  { id: "QQQ", label: "Nasdaq 100", symbol: "QQQ" },
  { id: "VNQ", label: "Real estate", symbol: "VNQ" },
  { id: "EFA", label: "Developed markets", symbol: "EFA" },
  { id: "BTC", label: "Bitcoin", symbol: "BTC-USD" },
  { id: "ETH", label: "Ethereum", symbol: "ETH-USD" },
] as const;

export type BenchmarkId = (typeof BENCHMARKS)[number]["id"];

const cache = new Map<string, { at: number; closes: { date: string; close: number }[] }>();

/** Daily closes from Yahoo's public chart. A failure returns an empty list so the portfolio still loads. */
export async function benchmarkCloses(id: BenchmarkId, from: string, to: string) {
  const found = BENCHMARKS.find((b) => b.id === id);
  if (!found) return [];
  const key = `${found.symbol}|${from}|${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.closes;
  const period1 = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000);
  const period2 = Math.floor(Date.parse(`${to}T00:00:00Z`) / 1000) + 86_400;
  try {
    const body = await fetchJson<{ chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } }>(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(found.symbol)}?period1=${period1}&period2=${period2}&interval=1d`,
    );
    const result = body.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const rows = stamps.flatMap((stamp, i) => {
      const close = closes[i];
      if (close == null || !Number.isFinite(close)) return [];
      return [{ date: new Date(stamp * 1000).toISOString().slice(0, 10), close }];
    });
    cache.set(key, { at: Date.now(), closes: rows });
    return rows;
  } catch {
    return [];
  }
}

/** Index both series to 100 at the first shared date, so a return can sit on one chart. */
export function indexTo(points: { date: string; value: number }[], closes: { date: string; close: number }[]) {
  if (points.length === 0 || closes.length === 0) return [];
  const byDate = new Map(closes.map((c) => [c.date, c.close]));
  let last = closes.find((c) => c.date <= points[0].date)?.close ?? closes[0].close;
  const startValue = points[0].value;
  const startClose = last;
  if (!(startValue > 0) || !(startClose > 0)) return [];
  return points.map((p) => {
    last = byDate.get(p.date) ?? last;
    return { date: p.date, portfolio: (p.value / startValue) * 100, benchmark: (last / startClose) * 100 };
  });
}
