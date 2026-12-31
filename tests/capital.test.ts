import { expect, test } from "vitest";
import { call, rpc } from "./helpers";

test("brokerage transfers leave spending and show up as capital flows", async () => {
  const before = (await call("GET", "/analytics/spending?from=2026-12-01&to=2026-12-31")).body.total as number;
  const synced = await call("POST", "/sync/batch", {
    source: "plaid",
    accounts: [
      { account_id: "chk-capital", institution: "Chase", name: "Checking", type: "depository", subtype: "checking", balance: 5000, balance_date: "2026-12-30" },
      { account_id: "fid-capital", institution: "Fidelity", name: "Brokerage", type: "investment", subtype: "brokerage", balance: 12000, balance_date: "2026-12-30" },
    ],
    transactions: [
      { transaction_id: "fid-out", account_id: "chk-capital", txn_date: "2026-12-15", merchant: "Fidelity", amount: -2000, category: "restaurants" },
      { transaction_id: "fid-in", account_id: "chk-capital", txn_date: "2026-12-20", merchant: "Fidelity", amount: 400 },
      { transaction_id: "venmo-self", account_id: "chk-capital", txn_date: "2026-12-18", merchant: "Venmo", amount: -50 },
    ],
  });
  expect(synced.status).toBe(200);

  const spending = (await call("GET", "/analytics/spending?from=2026-12-01&to=2026-12-31")).body.total as number;
  expect(spending).toBeCloseTo(before + 50, 1);

  const flows = await call("GET", "/capital-flows");
  expect(flows.status).toBe(200);
  const fidelity = flows.body.by_platform.find((row: { destination_id: string }) => row.destination_id === "fidelity");
  expect(fidelity).toMatchObject({ contributions: 2000, withdrawals: 400, current_value: 12000, history_incomplete: true, xirr: null });
  expect(flows.body.data_start).toBeTruthy();
  expect(flows.body.money.spending).toBeGreaterThanOrEqual(0);

  const override = await call("POST", "/capital-flows/override", { transaction_id: "fid-out", treat_as: "spending" });
  expect(override.status).toBe(200);
  expect(override.body.by_platform.find((row: { destination_id: string }) => row.destination_id === "fidelity").contributions).toBe(0);
  const spendingAfterOverride = (await call("GET", "/analytics/spending?from=2026-12-01&to=2026-12-31")).body.total as number;

  const classified = await call("POST", "/sync/batch", {
    source: "plaid",
    transactions: [
      { transaction_id: "card-pay", account_id: "chk-capital", txn_date: "2026-12-21", merchant: "Payment Thank You", amount: -200 },
      { transaction_id: "variant-in", account_id: "chk-capital", txn_date: "2026-12-22", merchant: "FEDWIRE CREDIT VARIANT FUND II GP", amount: 1500 },
      { transaction_id: "marcus-move", account_id: "chk-capital", txn_date: "2026-12-23", merchant: "Internet transfer to Marcus", amount: -300, category: "transfer" },
    ],
  });
  expect(classified.status).toBe(200);
  const spendingAfterCards = (await call("GET", "/analytics/spending?from=2026-12-01&to=2026-12-31")).body.total as number;
  expect(spendingAfterCards).toBeCloseTo(spendingAfterOverride, 1);
  const cleaned = await call("GET", "/capital-flows");
  const merchants = cleaned.body.unmapped.map((row: { merchant: string }) => row.merchant);
  expect(merchants).not.toContain("Payment Thank You");
  expect(merchants).not.toContain("Marcus");
  expect(cleaned.body.money.income.variant).toBeGreaterThanOrEqual(1500);
  expect(cleaned.body.money.spending_categories.length).toBeGreaterThan(0);

  const mapped = await call("POST", "/sync/batch", {
    source: "plaid",
    transactions: [
      { transaction_id: "ms-out", account_id: "chk-capital", txn_date: "2026-12-24", merchant: "Morgan Stanley", amount: -100000, category: "transfer" },
      { transaction_id: "capone", account_id: "chk-capital", txn_date: "2026-12-24", merchant: "CAPITAL ONE TRANSFER", amount: -50, category: "transfer" },
      { transaction_id: "verify", account_id: "chk-capital", txn_date: "2026-12-24", merchant: "ACCTVERIFY Capital One", amount: 0.12 },
      { transaction_id: "irs-tax", account_id: "chk-capital", txn_date: "2026-12-24", merchant: "IRS USATAXPYMT", amount: -800, category: "taxes" },
    ],
    positions: [
      { account_id: "fid-capital", snapshot_date: "2026-12-30", asset: "GOOGL", value_usd: 10000, cost_basis_usd: 9000 },
      { account_id: "fid-capital", snapshot_date: "2026-12-30", asset: "CASH", value_usd: 2000 },
      { account_id: "fid-capital", snapshot_date: "2026-12-30", asset: "UNKNOWN", value_usd: 500 },
    ],
  });
  expect(mapped.status).toBe(200);
  const covered = await call("GET", "/capital-flows");
  const fid = covered.body.by_platform.find((row: { destination_id: string }) => row.destination_id === "fidelity");
  expect(fid.cost_basis).toBeCloseTo(11000, 1);
  expect(fid.gain).toBeCloseTo(1000, 1);
  expect(fid.cost_coverage).toBeGreaterThan(0.9);
  expect(covered.body.unmapped.map((row: { merchant: string }) => row.merchant)).not.toContain("Morgan Stanley");
  expect(covered.body.unmapped.map((row: { merchant: string }) => row.merchant)).not.toContain("CAPITAL ONE TRANSFER");
  expect(covered.body.by_platform.find((row: { destination_id: string }) => row.destination_id === "etrade").contributions).toBe(100000);
  expect(covered.body.money.taxes).toBeGreaterThanOrEqual(800);

  const mcp = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_capital_flows", arguments: {} } });
  expect(mcp.body.result.structuredContent.by_platform).toBeTruthy();
});
