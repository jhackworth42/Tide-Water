import { describe, expect, it } from "vitest";
import { bankKind, investmentDrivers } from "@/lib/flight-deck";
import type { Holding } from "@/server/investments";

const holding = (asset: string, fields: Partial<Holding> = {}): Holding => ({
  asset, asset_name: asset, asset_class: "Stocks", account_id: "acct", account_name: "Brokerage",
  institution: null, quantity: 1, price: 100, value: 100, cost_basis: 80, gain: 20, gain_pct: .25,
  snapshot_date: "2026-12-28", change: 10, weight: .1, portfolio_weight: .1, sector: "Other", ...fields,
});

describe("Flight Deck", () => {
  it("opens on Flight Deck once, even when Classic was already saved", async () => {
    const { LAYOUT_DEFAULT_KEY, LAYOUT_KEY, readOverviewLayout } = await import("@/components/flight-deck");
    const data = new Map<string, string>([[LAYOUT_KEY, "classic"]]);
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
      removeItem: (key: string) => { data.delete(key); },
    };
    expect(readOverviewLayout(storage)).toBe("flight");
    expect(data.get(LAYOUT_KEY)).toBeUndefined();
    expect(data.get(LAYOUT_DEFAULT_KEY)).toBe("1");
    storage.setItem(LAYOUT_KEY, "classic");
    expect(readOverviewLayout(storage)).toBe("classic");
  });

  it("classifies bank accounts without assuming unclassified cash is checking", () => {
    expect(bankKind({ account_type: "checking", name: "Bank" })).toBe("Checking");
    expect(bankKind({ account_type: "savings", name: "Bank" })).toBe("Savings");
    expect(bankKind({ account_type: "cash", name: "Bank" })).toBe("Other cash");
    expect(bankKind({ account_type: null, name: "My Checking" })).toBe("Checking");
  });
  it("ranks unrealized P&L by magnitude and exposes incomplete cost coverage", () => {
    const rows = investmentDrivers([
      holding("A", { gain: 50, cost_basis: 100 }),
      holding("A", { account_id: "two", gain: null, cost_basis: null }),
      holding("B", { gain: -100, cost_basis: 200 }),
      holding("C", { gain: null, cost_basis: null }),
    ], "unrealized");
    expect(rows.map((r) => r.asset)).toEqual(["B", "A"]);
    expect(rows[0].pct).toBe(-.5);
    expect(rows[1]).toMatchObject({ amount: 50, pct: .5, detail: "1/2 positions with cost basis" });
  });
  it("does not turn a missing comparison into a zero return", () => {
    const rows = investmentDrivers([holding("A", { change: null }), holding("B", { change: -31 })], "snapshot");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ asset: "B", amount: -31, pct: null });
  });
});
