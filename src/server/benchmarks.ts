import { historicalCloses } from "./prices";

/** Copilot's benchmark list, mapped to symbols a public chart can price. */
export const BENCHMARKS = [
  { id: "SPY", label: "S&P 500", symbol: "SPY" },
  { id: "VOO", label: "S&P 500 (VOO)", symbol: "VOO" },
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

/** Daily closes from Yahoo's public chart. A failure returns an empty list so the portfolio still loads. */
export async function benchmarkCloses(id: BenchmarkId, from: string, to: string) {
  const found = BENCHMARKS.find((b) => b.id === id);
  if (!found) return [];
  return (await historicalCloses(found.symbol, from, to)).closes;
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
