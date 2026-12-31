import { expect, test } from "vitest";
import { call } from "./helpers";

test("investing contributions classify deposits and keep insert-only seeds", async () => {
  const synced = await call("POST", "/sync/batch", {
    source: "plaid",
    accounts: [{ account_id: "chk-invest", institution: "Chase", name: "Checking", type: "depository", subtype: "checking", balance: 4000, balance_date: "2026-12-30" }],
    transactions: [
      { transaction_id: "fid-auto", account_id: "chk-invest", txn_date: "2026-03-04", merchant: "FID BKG SVC LLC MONEYLINE", merchant_raw: "ORIG CO NAME:FID BKG SVC", amount: -500 },
      { transaction_id: "fid-manual", account_id: "chk-invest", txn_date: "2026-03-10", merchant: "MONEYLINE Z09527685", amount: -200 },
      { transaction_id: "rh-1", account_id: "chk-invest", txn_date: "2026-03-04", merchant: "Robinhood", amount: -225 },
      { transaction_id: "rh-2", account_id: "chk-invest", txn_date: "2026-03-11", merchant: "Robinhood", amount: -225 },
      { transaction_id: "rh-3", account_id: "chk-invest", txn_date: "2026-03-18", merchant: "Robinhood", amount: -225 },
      { transaction_id: "rh-once", account_id: "chk-invest", txn_date: "2026-03-20", merchant: "Robinhood", amount: -900 },
      { transaction_id: "cb-card", account_id: "chk-invest", txn_date: "2026-03-21", merchant: "Coinbase Card", amount: -40 },
      { transaction_id: "etrade-out", account_id: "chk-invest", txn_date: "2026-03-22", merchant: "Morgan Stanley", amount: -1000 },
      { transaction_id: "kraken-out", account_id: "chk-invest", txn_date: "2026-03-23", merchant: "Kraken", amount: -150 },
    ],
  });
  expect(synced.status).toBe(200);

  const first = await call("GET", "/investing-contributions?year=2026");
  expect(first.status).toBe(200);
  const fidelity = first.body.by_platform.find((row: { column: string }) => row.column === "fidelity");
  const robinhood = first.body.by_platform.find((row: { column: string }) => row.column === "robinhood");
  const kraken = first.body.by_platform.find((row: { column: string }) => row.column === "kraken");
  expect(fidelity.automatic).toBeGreaterThanOrEqual(500);
  expect(fidelity.manual).toBeGreaterThanOrEqual(200);
  expect(robinhood.automatic).toBeGreaterThanOrEqual(675);
  expect(robinhood.manual).toBeGreaterThanOrEqual(900);
  expect(kraken.manual).toBeGreaterThanOrEqual(150);
  expect(first.body.by_platform.find((row: { column: string }) => row.column === "roth_ira").manual).toBe(7500);
  expect(first.body.by_platform.find((row: { column: string }) => row.column === "401k").automatic).toBe(23500);
  expect(first.body.flags[0]).toContain("overlap");

  const created = await call("POST", "/investing-contributions/manual", {
    account: "other", year: 2026, month: 5, amount: 250, automatic: false, note: "manual other",
  });
  expect(created.status).toBe(200);
  const edited = await call("PATCH", "/investing-contributions/manual", {
    entry_id: created.body.manual.find((row: { note: string | null }) => row.note === "manual other").entry_id,
    account: "other", year: 2026, month: 5, amount: 300, automatic: false, note: "manual other",
  });
  expect(edited.status).toBe(200);
  expect(edited.body.by_month.find((row: { month: string }) => row.month === "2026-05").other).toBe(300);
  const seed = await call("GET", "/investing-contributions?year=2026");
  expect(seed.body.manual.find((row: { entry_id: string }) => row.entry_id === "seed-roth-2026").amount).toBe(7500);

  const openapi = await call("GET", "/openapi.json");
  expect(openapi.body.paths["/investing-contributions"]).toBeTruthy();
  expect(openapi.body.paths["/investing-contributions/manual"]).toBeTruthy();
});
