import { addDays } from "@/lib/dates";

export function washSaleUntil(buys: { date: string }[]) {
  if (buys.length === 0) return null;
  const latest = buys.map((buy) => buy.date).sort().at(-1)!;
  return addDays(latest, 30);
}
