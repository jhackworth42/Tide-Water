import { beforeAll, expect, test } from "vitest";
import { stableHash } from "@/server/settings";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
});

const trade = {
  trade_key: "t1", source: "broker", account_id: "a1", institution: "Test Broker", account_name: "Taxable", trade_date: "2026-01-05",
  trade_ts_utc: "2026-01-05T15:00:00-05:00", asset: "VTI", asset_class: "ETF", side: "buy", quantity: 2, price: 300, notional_usd: 600,
  fee: 0, is_cash_sweep: false,
};

test("stableHash matches db.py's stable_hash", () => {
  // python: hashlib.sha256("a|1||b".encode()).hexdigest()[:24]
  expect(stableHash("a", 1, null, "b")).toBe("67a4429f934f7658d058abeb");
});

test("trades insert once, stay untouched on repeat, and log every run", async () => {
  const first = (await call("POST", "/sync/trades", { source: "broker", rows: [trade, { ...trade, price: 301 }] })).body;
  expect(first).toMatchObject({ rows_read: 1, rows_inserted: 1, results: { trades: { duplicates_collapsed: 1 } } });
  const again = (await call("POST", "/sync/trades", { source: "broker", rows: [{ ...trade, price: 999 }] })).body;
  expect(again).toMatchObject({ rows_read: 1, rows_inserted: 0, rows_updated: 0 });
  const { items } = (await call("GET", "/trades")).body;
  expect(items).toHaveLength(1);
  // Last duplicate in a batch wins, and the offset was converted to UTC.
  expect(items[0].price).toBe(301);
  expect(items[0].trade_ts_utc).toBe("2026-01-05 20:00:00");
  const runs = (await call("GET", "/sync/runs")).body.items;
  expect(runs).toHaveLength(2);
  expect(runs.every((r: { status: string }) => r.status === "success")).toBe(true);
  const forced = (await call("POST", "/sync/trades", { update: true, rows: [{ ...trade, price: 302 }] })).body;
  expect(forced).toMatchObject({ rows_inserted: 0, rows_updated: 1 });
});

test("accounts and snapshots refresh; omitted columns stay and null clears", async () => {
  await call("POST", "/sync/accounts", { source: "broker", rows: [{ account_id: "a1", institution: "Test Broker", account_name: "Taxable", account_type: "brokerage", last4: "1111", active: true }] });
  const r = (await call("POST", "/sync/accounts", { rows: [{ account_id: "a1", last4: null, balance: 700 }] })).body;
  expect(r).toMatchObject({ rows_inserted: 0, rows_updated: 1 });
  expect((await call("GET", "/accounts/a1")).body).toMatchObject({
    institution: "Test Broker", last4: null, balance: 700, kind: "investment", source: "broker",
  });
});

test("an account with only positions gets its balance from them", async () => {
  const row = { snapshot_date: "2026-01-05", account_id: "wallet", institution: "Chain", account_name: "Crypto wallet", asset: "BTC", quantity: 0.1, value_usd: 9000 };
  await call("POST", "/sync/positions", { source: "chain", rows: [row, { ...row, asset: "ETH", value_usd: 1000 }] });
  expect((await call("GET", "/accounts/wallet")).body).toMatchObject({ balance: 10000, kind: "crypto", balance_source: "positions" });
  const r = (await call("POST", "/sync/positions", { source: "chain", rows: [{ ...row, value_usd: 9500 }] })).body;
  expect(r).toMatchObject({ rows_inserted: 0, rows_updated: 1 });
  expect((await call("GET", "/accounts/wallet")).body.balance).toBe(10500);
});

test("re-syncing a transaction refreshes bank facts and keeps edits", async () => {
  const row = { transaction_id: "x1", account_id: "card", txn_date: "2026-01-04", merchant: "SQ *BLUE BOTTLE", amount: -6.5, status: "pending" };
  await call("POST", "/sync/transactions", { source: "bank", rows: [row] });
  const before = (await call("GET", "/transactions/x1")).body;
  expect(before).toMatchObject({ category_id: "coffee", category_source: "auto", reviewed: false });
  await call("PATCH", "/transactions/x1", { category_id: "restaurants", merchant: "Blue Bottle", notes: "with Sam", tags: ["date"] });
  const r = (await call("POST", "/sync/transactions", {
    source: "bank", rows: [{ ...row, transaction_id: "x1-posted", pending_transaction_id: "x1", amount: -7.5, status: "posted", category: "Coffee" }],
  })).body;
  expect(r).toMatchObject({ rows_inserted: 0, rows_updated: 1 });
  expect((await call("GET", "/transactions/x1-posted")).body).toMatchObject({
    amount: -7.5, status: "posted", category_id: "restaurants", merchant: "Blue Bottle", notes: "with Sam", tags: ["date"],
  });
  expect((await call("GET", "/transactions/x1")).status).toBe(404);
});

test("unknown categories are reported, or created on request", async () => {
  const row = { transaction_id: "x2", account_id: "card", txn_date: "2026-01-04", merchant: "Paws", amount: -20, category: "Pets" };
  const r = (await call("POST", "/sync/transactions", { rows: [row] })).body;
  expect(r.results.transactions.unknown_categories).toEqual(["Pets"]);
  await call("POST", "/sync/transactions", { create_categories: true, rows: [{ ...row, transaction_id: "x3" }] });
  expect((await call("GET", "/transactions/x3")).body.category_name).toBe("Pets");
});

test("a derived key makes rows without one safe to repeat", async () => {
  const flow = { account_id: "a1", flow_date: "2026-01-02", flow_type: "deposit", amount: 500 };
  expect((await call("POST", "/sync/cash-flows", { source: "s", rows: [flow] })).body.rows_inserted).toBe(1);
  expect((await call("POST", "/sync/cash-flows", { source: "s", rows: [flow] })).body.rows_inserted).toBe(0);
});

test("a bad row fails the whole batch and names the problem", async () => {
  const total = (await call("GET", "/trades")).body.total;
  const bad = await call("POST", "/sync/batch", { trades: [{ ...trade, trade_key: "t9" }, { ...trade, trade_key: "t10", trade_date: "2026-02-31" }] });
  expect(bad.status).toBe(400);
  expect(bad.body.error.message).toContain("trades.1.trade_date");
  expect((await call("GET", "/trades")).body.total).toBe(total);
  expect((await call("POST", "/sync/batch", {})).status).toBe(400);
});
