import { expect, test } from "vitest";
import { holdingPeriod, reconstructLots, washSaleBuys, type TlhTrade } from "@/server/tlh";
import { call } from "./helpers";

const buy = (id: string, date: string, qty: number, cost: number, account = "tax"): TlhTrade => ({
  id, account_id: account, asset: "VTI", date, side: "buy", quantity: qty, cost,
});
const sell = (id: string, date: string, qty: number): TlhTrade => ({
  id, account_id: "tax", asset: "VTI", date, side: "sell", quantity: qty, cost: 0,
});

test("FIFO, HIFO and specific-ID leave different open lots", () => {
  const trades = [buy("a", "2025-01-01", 1, 100), buy("b", "2025-06-01", 1, 200), { ...sell("s", "2025-07-01", 1), lot_id: "b" }];
  expect(reconstructLots(trades, "fifo", "2025-12-31").map((lot) => lot.id)).toEqual(["b"]);
  expect(reconstructLots(trades, "hifo", "2025-12-31").map((lot) => lot.id)).toEqual(["a"]);
  expect(reconstructLots(trades, "specific", "2025-12-31").map((lot) => lot.id)).toEqual(["a"]);
});

test("a lot is long-term only after the one-year anniversary", () => {
  expect(holdingPeriod("2025-01-15", "2026-01-15").term).toBe("short");
  expect(holdingPeriod("2025-01-15", "2026-01-16").term).toBe("long");
  expect(holdingPeriod("2025-01-15", "2026-01-15").days_to_long_term).toBe(1);
});

test("wash-sale window includes day 30 and not day 31, across accounts", () => {
  const trades = [buy("ira", "2026-11-30", 1, 100, "roth"), buy("old", "2026-11-29", 1, 100, "tax")];
  expect(washSaleBuys(trades, "VTI", "2026-12-30").map((trade) => trade.id)).toEqual(["ira"]);
  expect(washSaleBuys(trades, "VTI", "2026-12-31").map((trade) => trade.id)).toEqual([]);
});

test("aggregate basis is used when trade lots do not cover the position", async () => {
  await call("POST", "/data/clear-sample", {});
  await call("POST", "/accounts", { account_id: "tax", account_name: "Taxable", kind: "investment", balance: 500 });
  await call("POST", "/sync/positions", { source: "test", rows: [
    { account_id: "tax", snapshot_date: "2026-12-30", asset: "VTI", quantity: 2, price: 200, value_usd: 400, cost_basis_usd: 2000 },
  ] });
  const harvest = (await call("GET", "/tax/harvest?as_of=2026-12-30")).body;
  expect(harvest.disclaimer).toBe("estimate, not tax advice");
  expect(harvest.lots[0]).toMatchObject({ asset: "VTI", basis_source: "aggregate", confidence: "low" });
  expect(harvest.lots[0].gain).toBeLessThan(0);
  expect(harvest.partial_accounts).toContain("Taxable");
});
