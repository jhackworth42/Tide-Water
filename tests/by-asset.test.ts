import { beforeAll, expect, test } from "vitest";
import { bucketForHolding } from "@/lib/asset-buckets";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
  await call("POST", "/accounts", { account_id: "bank", account_name: "Checking", kind: "cash", balance: 1000 });
  await call("POST", "/accounts", { account_id: "broker", account_name: "Brokerage", kind: "investment", balance: 1500 });
  await call("POST", "/accounts", { account_id: "coin", account_name: "Coinbase Crypto", institution: "Coinbase", kind: "crypto", balance: 400 });
  await call("POST", "/accounts", { account_id: "van", account_name: "Vanguard HAA", institution: "Vanguard", kind: "investment", balance: 200 });
  await call("POST", "/accounts", { account_id: "empty", account_name: "Empty IRA", kind: "investment", balance: 0 });
  await call("POST", "/sync/positions", {
    source: "test",
    rows: [
      { account_id: "broker", snapshot_date: "2026-12-30", asset: "VTI", quantity: 2, price: 400, value_usd: 800, cost_basis_usd: 700 },
      { account_id: "broker", snapshot_date: "2026-12-30", asset: "SPAXX", quantity: 200, price: 1, value_usd: 200 },
      { account_id: "broker", snapshot_date: "2026-12-30", asset: "USDC", quantity: 50, price: 1, value_usd: 50 },
    ],
  });
  await call("POST", "/sync/balances", { source: "test", rows: [{ account_id: "broker", balance_date: "2026-12-30", balance: 1500 }] });
});

test("asset buckets put cash, stocks and stablecoins in the right class", () => {
  expect(bucketForHolding("SPAXX", "Cash")).toBe("cash");
  expect(bucketForHolding("USDC", "Crypto")).toBe("cash");
  expect(bucketForHolding("VTI", "ETFs")).toBe("stocks");
  expect(bucketForHolding("BTC", "Crypto")).toBe("crypto");
  expect(bucketForHolding("FXAIX", "Funds", "500 Index")).toBe("other");
});

test("by-asset totals include bank cash and balance-only accounts", async () => {
  const view = (await call("GET", "/investments/by-asset")).body;
  expect(view.cash_total).toBe(1000);
  expect(view.investments_total).toBe(2100);
  expect(Math.abs(view.difference)).toBeLessThan(1);
  const cash = view.classes.find((c: { key: string }) => c.key === "cash");
  const crypto = view.classes.find((c: { key: string }) => c.key === "crypto");
  const unclassified = view.classes.find((c: { key: string }) => c.key === "unclassified");
  expect(cash.value).toBe(1250);
  expect(crypto.assets.some((a: { symbol: string; value: number }) => a.symbol === "Coinbase Crypto" && a.value === 400)).toBe(true);
  expect(unclassified.assets.some((a: { symbol: string }) => a.symbol === "Vanguard HAA")).toBe(true);
});

test("a manual holding is priced and stored", async () => {
  const saved = await call("POST", "/accounts/van/holdings", { asset: "VTI", quantity: 0.1 });
  expect(saved.status).toBe(200);
  expect(saved.body.price).toBeGreaterThan(0);
  const holdings = (await call("GET", "/holdings?account_id=van")).body;
  expect(holdings.items[0]).toMatchObject({ asset: "VTI", quantity: 0.1 });
  const account = (await call("GET", "/accounts/van")).body;
  expect(account.balance).toBe(200);
});
