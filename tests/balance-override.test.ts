import { expect, test } from "vitest";
import { call, rpc } from "./helpers";

test("a balance override wins until a newer Plaid sync arrives", async () => {
  const before = (await call("GET", "/net-worth")).body.net_worth as number;
  const synced = await call("POST", "/sync/batch", {
    source: "plaid",
    accounts: [{ account_id: "marcus-test", institution: "Marcus", name: "Online Savings", type: "depository", subtype: "savings", mask: "6302", balance: 34871.86, balance_date: "2026-10-24" }],
    balances: [{ account_id: "marcus-test", balance: 34871.86, balance_date: "2026-10-24", source: "plaid" }],
  });
  expect(synced.status).toBe(200);
  const stale = (await call("GET", "/accounts/marcus-test")).body;
  expect(stale.balance).toBeCloseTo(34871.86, 2);

  const set = await call("POST", "/accounts/marcus-test/balance-override", {
    balance: 1700,
    as_of: "2026-12-30",
    note: "User-reported; Marcus link broken since Oct 24",
  });
  expect(set.status).toBe(200);
  expect(set.body.account).toMatchObject({ balance: 1700, balance_date: "2026-12-30", balance_source: "override" });

  const older = await call("POST", "/sync/batch", {
    source: "plaid",
    balances: [{ account_id: "marcus-test", balance: 34000, balance_date: "2026-10-25", source: "plaid" }],
  });
  expect(older.status).toBe(200);
  expect((await call("GET", "/accounts/marcus-test")).body.balance).toBe(1700);

  const after = (await call("GET", "/net-worth")).body.net_worth as number;
  expect(after).toBeCloseTo(before + 1700, 1);

  const mcp = await rpc({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "set_balance_override", arguments: { account_id: "marcus-test", balance: 1700, as_of: "2026-12-29", note: "again" } },
  });
  expect(mcp.body.result.structuredContent.account.balance).toBe(1700);

  const newer = await call("POST", "/sync/batch", {
    source: "plaid",
    balances: [{ account_id: "marcus-test", balance: 1800, balance_date: "2026-12-30", source: "plaid" }],
  });
  expect(newer.status).toBe(200);
  expect((await call("GET", "/accounts/marcus-test")).body).toMatchObject({ balance: 1800, balance_source: "plaid" });
});
