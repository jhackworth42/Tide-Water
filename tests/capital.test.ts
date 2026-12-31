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
  expect(fidelity).toMatchObject({ contributions: 2000, withdrawals: 400, net_contributed: 1600, current_value: 12000 });
  expect(fidelity.gain).toBeCloseTo(10400, 1);
  expect(fidelity.xirr).not.toBeNull();
  expect(flows.body.data_start).toBeTruthy();

  const override = await call("POST", "/capital-flows/override", { transaction_id: "fid-out", treat_as: "spending" });
  expect(override.status).toBe(200);
  expect(override.body.by_platform.find((row: { destination_id: string }) => row.destination_id === "fidelity").contributions).toBe(0);

  const mcp = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_capital_flows", arguments: {} } });
  expect(mcp.body.result.structuredContent.by_platform).toBeTruthy();
});
