import { round2 } from "./settings";

export type KnownLot = { quantity: number; cost: number };

export type ResidualLot = {
  label: "Before history";
  quantity: number;
  cost: number | null;
  average: number | null;
  basis_unknown: boolean;
  estimated: true;
};

/** Shares held beyond the reconstructed lots. Cost is the aggregate basis minus the known lots. */
export function residualLot(heldQuantity: number, aggregateCost: number | null, lots: KnownLot[]): ResidualLot | null {
  const knownQty = lots.reduce((sum, lot) => sum + lot.quantity, 0);
  const knownCost = lots.reduce((sum, lot) => sum + lot.cost, 0);
  const quantity = heldQuantity - knownQty;
  if (!(quantity > 1e-6)) return null;
  if (aggregateCost == null) {
    return { label: "Before history", quantity, cost: null, average: null, basis_unknown: true, estimated: true };
  }
  const cost = round2(aggregateCost - knownCost);
  if (cost < 0) {
    return { label: "Before history", quantity, cost: null, average: null, basis_unknown: true, estimated: true };
  }
  return { label: "Before history", quantity, cost, average: cost / quantity, basis_unknown: false, estimated: true };
}

export function beforeHistoryLabel(historyStart: string | null) {
  if (!historyStart) return "before history";
  const date = new Date(`${historyStart}T00:00:00Z`);
  return `before ${date.toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}`;
}

export { washSaleUntil } from "./tlh-wash";

export function lotSummary(recent: { gain: number | null }[], earlier: { gain: number | null } | null) {
  const recentGain = recent.reduce((sum, lot) => sum + (lot.gain ?? 0), 0);
  const earlierGain = earlier?.gain ?? null;
  const total = recentGain + (earlierGain ?? 0);
  const money = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;
  const parts = [`${recent.length} recent lot${recent.length === 1 ? "" : "s"}: ${money(recentGain)}`];
  if (earlier) parts.push(`Earlier shares: ${earlierGain == null ? "basis unknown" : money(earlierGain)}`);
  parts.push(`Total ${money(total)}`);
  return parts.join(" · ");
}
