import type { Account } from "@/server/accounts";
import type { Holding } from "@/server/investments";

export type BankKind = "Checking" | "Savings" | "Other cash";

/** Explicit classification only: an unclassified cash account isn't necessarily checking. */
export function bankKind(account: Pick<Account, "account_type" | "name">): BankKind {
  const type = account.account_type ?? "";
  const classify = (value: string): BankKind | null => {
    if (/\b(checking|current account|chequing)\b/i.test(value)) return "Checking";
    if (/\b(savings?|money market|certificate of deposit|cd|time deposit)\b/i.test(value)) return "Savings";
    return null;
  };
  return classify(type.replaceAll("_", " ")) ?? classify(account.name) ?? "Other cash";
}

export type DriverBasis = "unrealized" | "snapshot";
export type Driver = { key: string; asset: string; detail: string; amount: number; pct: number | null };

/**
 * Unrealized P&L uses only positions with known cost basis. Incomplete asset-level
 * coverage is noted. Snapshot movement is an account-position value delta, not
 * investment return; purchases, sales and transfers may change it.
 */
export function investmentDrivers(holdings: Holding[], basis: DriverBasis): Driver[] {
  if (basis === "snapshot") {
    return holdings.flatMap((h, index) =>
      h.change == null ? [] : [{
        key: `${h.account_id ?? "unknown"}:${h.asset}:${index}`,
        asset: h.asset,
        detail: [h.account_name, h.snapshot_date].filter(Boolean).join(" · "),
        amount: h.change,
        pct: null,
      }],
    ).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  }
  const grouped = new Map<string, { amount: number; cost: number; known: number; total: number; name: string | null }>();
  for (const h of holdings) {
    const g = grouped.get(h.asset) ?? { amount: 0, cost: 0, known: 0, total: 0, name: h.asset_name };
    g.total++;
    if (h.gain != null && h.cost_basis != null) {
      g.amount += h.gain;
      g.cost += h.cost_basis;
      g.known++;
    }
    grouped.set(h.asset, g);
  }
  return [...grouped].flatMap(([asset, g]) => g.known === 0 ? [] : [{
    key: asset,
    asset,
    detail: g.known !== g.total ? `${g.known}/${g.total} positions with cost basis` : g.name ?? "All recorded positions",
    amount: g.amount,
    pct: g.cost > 0 ? g.amount / g.cost : null,
  }]).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}
