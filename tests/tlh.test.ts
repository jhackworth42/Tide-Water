import { expect, test } from "vitest";
import { parseLotCsv } from "@/server/lot-import";
import { residualLot } from "@/server/residual-lot";
import { washSaleUntil } from "@/server/tlh-wash";
import { harvestSavings, holdingPeriod, reconstructLots, washSaleBuys, type TlhTrade } from "@/server/tlh";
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
  expect(harvest.lots[0]).toMatchObject({ asset: "VTI", basis_source: "aggregate", confidence: "low", label: "before history" });
  expect(harvest.lots[0].gain).toBeLessThan(0);
  expect(harvest.partial_accounts).toContain("Taxable");
});

test("accounts left out of net worth are left out of harvest lots", async () => {
  await call("POST", "/data/clear-sample", {});
  await call("POST", "/accounts", { account_id: "hyperliquid:0x6f65", account_name: "Hyperliquid 0x6f65…099d", kind: "crypto", balance: 1000 });
  await call("POST", "/accounts", { account_id: "wallet_d0412f357b788c2d", account_name: "Hyperliquid — Hyperliquid 0x6f65…099d", kind: "crypto", balance: 1000 });
  await call("PATCH", "/accounts/wallet_d0412f357b788c2d", { include_in_net_worth: false });
  await call("POST", "/sync/positions", { source: "test", rows: [
    { account_id: "hyperliquid:0x6f65", snapshot_date: "2026-12-30", asset: "BTC", quantity: 1, price: 100, value_usd: 100, cost_basis_usd: 1000000 },
    { account_id: "wallet_d0412f357b788c2d", snapshot_date: "2026-12-30", asset: "UBTC", quantity: 1, price: 100, value_usd: 100, cost_basis_usd: 1000000 },
  ] });
  const harvest = (await call("GET", "/tax/harvest?as_of=2026-12-30")).body;
  expect(harvest.lots.some((lot: { account_id: string }) => lot.account_id === "wallet_d0412f357b788c2d")).toBe(false);
  expect(harvest.candidates.some((lot: { account_id: string }) => lot.account_id === "wallet_d0412f357b788c2d")).toBe(false);
  expect(harvest.lots.some((lot: { account_id: string; asset: string }) => lot.account_id === "hyperliquid:0x6f65" && lot.asset === "BTC")).toBe(true);
});

test("harvesting saves nothing this year once realized losses already pass the $3,000 offset", () => {
  const savings = harvestSavings({ realized: -3624.16, harvestSt: 5000, harvestLt: 0, stRate: 0.35, ltRate: 0.15, stateRate: 0.0495 });
  expect(savings.estimated_tax_saved_this_year).toBe(0);
  expect(savings.carryforward_added).toBe(5000);
  expect(savings.offset_already_used).toBe(true);
});

test("a residual lot fills shares bought before trade history", () => {
  const residual = residualLot(45.362, 12185.62, [{ quantity: 25.362, cost: 7990.54 }]);
  expect(residual?.quantity).toBeCloseTo(20, 5);
  expect(residual?.cost).toBeCloseTo(4195.08, 2);
  expect(residual?.average).toBeCloseTo(209.754, 2);
  expect(residualLot(10, 100, [{ quantity: 4, cost: 140 }])?.basis_unknown).toBe(true);
});

test("a buy on Dec 15 washes a loss sale through Jan 14", () => {
  expect(washSaleUntil([{ date: "2026-12-15" }])).toBe("2027-01-14");
});

test("Fidelity lots and Robinhood buys parse from CSV", () => {
  const fidelity = parseLotCsv("Date acquired,Quantity,Cost basis\nNov-25-2025,1.5,400\n", "fid", "GOOGL - View open lots.csv");
  expect(fidelity.lots[0]).toMatchObject({ asset: "GOOGL", acquired: "2025-11-25", quantity: 1.5, cost: 400 });
  const robinhood = parseLotCsv("Activity Date,Instrument,Trans Code,Quantity,Price,Amount\n11/25/2025,GOOGL,Buy,1.5,$200,($300)\n", "rh");
  expect(robinhood.trades[0]).toMatchObject({ asset: "GOOGL", side: "buy", quantity: 1.5, trade_date: "2025-11-25" });
});

test("a position that is up can still have harvestable losing lots", async () => {
  await call("POST", "/accounts", { account_id: "fidelity", account_name: "Fidelity Individual", kind: "investment", balance: 13162 });
  await call("POST", "/sync/positions", { source: "test", rows: [
    { account_id: "fidelity", snapshot_date: "2026-12-30", asset: "GOOGL", quantity: 45.362, price: 290.16, value_usd: 13162.24, cost_basis_usd: 12185.62 },
  ] });
  await call("POST", "/sync/trades", { source: "test", rows: [
    { trade_key: "g-loss", account_id: "fidelity", trade_date: "2025-11-25", asset: "GOOGL", side: "buy", quantity: 25.362, price: 900, notional_usd: 22825.8 },
    { trade_key: "g-wash", account_id: "fidelity", trade_date: "2026-12-15", asset: "GOOGL", side: "buy", quantity: 0.1, price: 290, notional_usd: 29 },
  ] });
  const lots = (await call("GET", "/investments/open-lots?asset=GOOGL&account_id=fidelity")).body;
  expect(lots.items.some((lot: { estimated: boolean; quantity: number }) => lot.estimated && Math.abs(lot.quantity - 19.9) < 0.01)).toBe(true);
  expect(lots.quantity).toBeCloseTo(45.362, 3);
  const harvest = (await call("GET", "/tax/harvest?as_of=2026-12-30")).body;
  const googl = harvest.candidates.filter((lot: { asset: string; account_id: string }) => lot.asset === "GOOGL" && lot.account_id === "fidelity");
  expect(googl.some((lot: { basis_source: string; gain: number }) => lot.basis_source === "lots" && lot.gain < 0)).toBe(true);
  expect(googl.some((lot: { wash_sale_until: string | null }) => lot.wash_sale_until === "2027-01-14")).toBe(true);
  expect(harvest.lots.filter((lot: { asset: string; account_id: string }) => lot.asset === "GOOGL" && lot.account_id === "fidelity").length).toBeGreaterThan(1);
});
