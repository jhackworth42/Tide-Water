import { beforeAll, expect, test } from "vitest";
import { addMonths, monthStart, nextDayOfMonth } from "@/lib/dates";
import { currentPeriod } from "@/server/credits";
import { nextDue } from "@/server/recurring";
import { call, rpc, TOKEN } from "./helpers";

let today = "";
beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
  today = (await call("GET", "/settings")).body.today;
  await call("POST", "/accounts", { account_id: "chk", account_name: "Checking", kind: "cash", balance: 1000 });
});

const add = async (merchant: string, amount: number, extra: object = {}) =>
  (await call("POST", "/transactions", { account_id: "chk", txn_date: today, merchant, amount, ...extra })).body;

test("dates clamp to short months without drifting", () => {
  expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  expect(nextDue("2026-01-31", "monthly", "2026-03-01")).toBe("2026-03-31");
  expect(nextDue("2026-01-02", "biweekly", "2026-01-20")).toBe("2026-01-30");
  expect(nextDayOfMonth("2026-02-15", 31)).toBe("2026-02-28");
});

test("a card credit renews into the period that holds today", () => {
  const credit = { cadence: "quarterly" as const, period_start: "2025-10-01", expires_on: "2025-12-31", auto_renew: true, amount_used: 40 };
  expect(currentPeriod(credit, "2026-05-10")).toMatchObject({ period_start: "2026-04-01", expires_on: "2026-06-30", amount_used: 0 });
  expect(currentPeriod({ ...credit, auto_renew: false }, "2026-05-10")).toMatchObject({ amount_used: 40, expires_on: "2025-12-31" });
});

test("rules categorize new rows, apply to old ones, and respect manual choices", async () => {
  const old = await add("ACME STORE 12", -40);
  const manual = await add("ACME STORE 13", -50, { category_id: "gifts" });
  const small = await add("ACME STORE 14", -5);
  const rule = (await call("POST", "/rules", { match_type: "regex", pattern: "acme\\s+store", min_amount: 10, set_category_id: "shopping", rename_to: "Acme", add_tags: ["acme"] })).body;
  const preview = (await call("POST", `/rules/${rule.rule_id}/apply`, { dry_run: true })).body;
  expect(preview).toMatchObject({ matched: 2, changed: 2, kept_manual: 1 });
  expect((await call("GET", `/transactions/${old.transaction_id}`)).body.category_id).toBe(null);
  await call("POST", `/rules/${rule.rule_id}/apply`, {});
  expect((await call("GET", `/transactions/${old.transaction_id}`)).body).toMatchObject({ category_id: "shopping", merchant: "Acme", tags: ["acme"] });
  expect((await call("GET", `/transactions/${manual.transaction_id}`)).body.category_id).toBe("gifts");
  expect((await call("GET", `/transactions/${small.transaction_id}`)).body.category_id).toBe(null);
  await call("POST", "/sync/transactions", { rows: [{ transaction_id: "r1", account_id: "chk", txn_date: today, merchant: "ACME STORE 99", amount: -30, category: "Groceries" }] });
  expect((await call("GET", "/transactions/r1")).body).toMatchObject({ category_id: "shopping", category_source: "rule" });
  expect((await call("POST", "/rules", { match_type: "regex", pattern: "(", set_category_id: "shopping" })).status).toBe(400);
  expect((await call("POST", "/rules", { pattern: "x", set_category_id: "nope" })).status).toBe(400);
});

test("splits must add up, and spending follows the split", async () => {
  const t = await add("Warehouse", -100, { category_id: "groceries" });
  const path = `/transactions/${t.transaction_id}/splits`;
  expect((await call("PUT", path, { splits: [{ category_id: "groceries", amount: -60 }, { category_id: "travel", amount: -30 }] })).status).toBe(400);
  expect((await call("PUT", path, { splits: [{ category_id: "groceries", amount: -60 }, { category_id: "travel", amount: -40 }] })).body.splits).toHaveLength(2);
  const s = (await call("GET", "/analytics/spending")).body.categories;
  expect(s.find((c: { category_id: string }) => c.category_id === "travel").spent).toBe(40);
  expect((await call("GET", "/transactions?category_id=travel")).body.total).toBe(1);
});

test("budgets roll over, change for one month, and skip transfers and exclusions", async () => {
  const last = addMonths(monthStart(today), -1);
  await call("PUT", "/budgets", { category_id: "coffee", month: last.slice(0, 7), amount: 50, rollover: true });
  await call("POST", "/transactions", { account_id: "chk", txn_date: last, merchant: "Cafe", amount: -20, category_id: "coffee" });
  await add("Cafe", -10, { category_id: "coffee" });
  await add("Cafe", -99, { category_id: "coffee", excluded: true });
  const line = async (m: string) =>
    (await call("GET", `/budgets?month=${m.slice(0, 7)}`)).body.budgeted.find((l: { category_id: string }) => l.category_id === "coffee");
  expect(await line(today)).toMatchObject({ budget: 50, carried: 30, available: 80, spent: 10, remaining: 70 });
  await call("PUT", "/budgets", { category_id: "coffee", amount: 75, scope: "month" });
  expect(await line(today)).toMatchObject({ budget: 75, carried: 30 });
  expect(await line(addMonths(today, 1))).toMatchObject({ budget: 50 });
  await call("DELETE", "/budgets/coffee");
  expect(await line(today)).toBeUndefined();
});

test("filters reject bad input and treat SQL as text", async () => {
  expect((await call("GET", "/transactions?sort=amount;drop table accounts")).status).toBe(400);
  expect((await call("GET", "/transactions?from=2026-13-01")).status).toBe(400);
  expect((await call("GET", `/transactions?search=${encodeURIComponent("'; drop table transactions; --")}`)).body.total).toBe(0);
  expect((await call("GET", "/transactions?search=100%25")).body.total).toBe(0);
  expect((await call("GET", "/nope")).status).toBe(404);
  expect((await call("PUT", "/accounts")).status).toBe(405);
});

test("CSV export quotes text and defuses formulas", async () => {
  await add('=HYPERLINK("http://x","y")', -3);
  const { body, headers } = await call("GET", "/transactions/export.csv");
  expect(headers.get("content-type")).toContain("text/csv");
  expect(body).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
});

test("the token opens the API, a wrong one never falls back to the session", async () => {
  expect((await call("GET", "/accounts", undefined, { authorization: "Bearer nope" })).status).toBe(401);
  expect((await call("GET", "/accounts", undefined, { authorization: `Basic ${TOKEN}` })).status).toBe(401);
  // Off the published host the identity helper simulates a signed-in viewer.
  expect((await call("GET", "/accounts", undefined, {})).status).toBe(200);
  expect((await call("POST", "/ask", { question: "net worth" }, {})).status).toBe(403);
  expect((await call("POST", "/ask", { question: "net worth" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await call("POST", "/ask", { question: "net worth" }, { "sec-fetch-site": "same-origin" })).status).toBe(200);
  expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer nope" })).status).toBe(401);
});

test("a second viewer is refused until the owner shares", async () => {
  const { setSetting } = await import("@/server/settings");
  await setSetting("owner", "user:someone-else");
  expect((await call("GET", "/accounts", undefined, {})).status).toBe(403);
  await call("PATCH", "/settings", { share_with_viewers: true });
  expect((await call("GET", "/accounts", undefined, {})).status).toBe(200);
});

test("MCP lists every tool, runs them, and reports failures as tool errors", async () => {
  const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  expect(init.body.result.protocolVersion).toBe("2025-06-18");
  expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  const names = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result.tools.map((t: { name: string }) => t.name);
  expect(names).toEqual([
    "get_net_worth", "list_accounts", "query_transactions", "get_budget_status", "get_spending_breakdown", "list_recurring",
    "list_bank_alerts", "update_bank_alert_settings",
    "list_card_credits", "get_tax_harvest", "get_portfolio_holdings", "query_trades", "list_securities", "list_security_lots", "get_investment_performance", "get_investment_counterfactual",
    "upsert_sync_batch", "update_transaction", "create_category_rule",
    "list_wallets", "add_wallet", "sync_exchanges", "sync_wallets", "update_recurring", "detect_recurring",
    "list_reimbursements", "update_reimbursement", "match_reimbursements", "list_opportunities", "create_opportunity", "update_opportunity",
    "put_card_benefit_catalog", "list_card_benefits", "update_card_benefit",
    "put_card_offers", "list_card_offers", "set_balance_override", "get_investing_contributions", "save_investing_contribution", "get_capital_flows", "set_capital_override", "list_grok_savings", "create_grok_savings", "update_grok_savings", "update_card_offer",
    "list_money_findings", "update_money_finding", "mark_expected_refund", "save_duplicate_rule", "list_return_windows", "save_return_window", "list_trials", "save_trial", "list_price_watches", "save_price_watch", "check_price_watch", "list_settlements", "save_settlement",
  ]);
  const run = async (name: string, args: object = {}) =>
    (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } })).body.result;
  for (const name of names.slice(0, 9)) expect((await run(name)).isError, name).toBeUndefined();
  const pushed = await run("upsert_sync_batch", { source: "mcp", transactions: [{ transaction_id: "m1", account_id: "chk", txn_date: today, merchant: "Kiosk", amount: -4 }] });
  expect(pushed.structuredContent.rows_inserted).toBe(1);
  expect((await run("update_transaction", { transaction_id: "m1", category_id: "coffee", reviewed: true })).structuredContent.category_id).toBe("coffee");
  expect((await run("create_category_rule", { pattern: "kiosk", set_category_id: "coffee", apply_to_existing: true })).structuredContent.applied.matched).toBe(1);
  expect((await run("update_transaction", { transaction_id: "missing", reviewed: true })).isError).toBe(true);
});
