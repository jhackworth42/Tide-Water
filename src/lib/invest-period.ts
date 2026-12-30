import { addDays, addMonths } from "./dates";

export const INVEST_PERIODS = ["1D", "7D", "1M", "6M", "YTD", "ALL"] as const;
export type InvestPeriod = (typeof INVEST_PERIODS)[number];

export function investPeriodStart(period: InvestPeriod, today: string): string | null {
  if (period === "ALL") return null;
  if (period === "YTD") return `${today.slice(0, 4)}-01-01`;
  if (period === "1D") return addDays(today, -1);
  if (period === "7D") return addDays(today, -7);
  return addMonths(today, period === "1M" ? -1 : -6);
}

export type PnlQuality = "prices" | "approximate" | "cost" | "missing";

/** Price move on the shares held now. A quantity change makes the dollar figure approximate. */
export function pricePnl(quantity: number | null, start: number | null, end: number | null, quantityChanged: boolean) {
  if (quantity == null || start == null || end == null || !(start > 0) || !(end > 0)) return null;
  return { amount: quantity * (end - start), quality: quantityChanged ? "approximate" as const : "prices" as const };
}
