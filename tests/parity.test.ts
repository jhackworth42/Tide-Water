import { beforeAll, expect, test } from "vitest";
import { call } from "./helpers";

let today = "";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
  today = (await call("GET", "/settings")).body.today;
  await call("POST", "/accounts", { account_id: "parity", account_name: "Parity checking", kind: "cash", balance: 2500 });
});

test("overview reports spending pace and a comparison with last month", async () => {
  const overview = (await call("GET", "/overview")).body;
  expect(overview.spending.points.length).toBeGreaterThan(0);
  expect(overview.spending.guide.length).toBe(overview.spending.points.length);
  expect(overview.previous_cash_flow).toMatchObject({ income: expect.any(Number), spending: expect.any(Number) });
  expect(overview.free_to_spend === null || typeof overview.free_to_spend === "number").toBe(true);
});

test("accounts accept a range without changing the default list shape", async () => {
  const plain = (await call("GET", "/accounts")).body.items[0];
  expect(plain.change).toBeUndefined();
  expect(plain.change_30d).toEqual(expect.any(Number));
  const ranged = (await call("GET", "/accounts?range=3M")).body.items.find((a: { account_id: string }) => a.account_id === "parity");
  expect(ranged.change).toEqual(expect.any(Number));
  expect(ranged.change_range).toBe("3M");
});

test("goals can be saved, follow an account, and be removed", async () => {
  const created = await call("POST", "/goals", { name: "Emergency", target_amount: 1000, account_id: "parity" });
  expect(created.status).toBe(200);
  expect(created.body.saved_amount).toBe(2500);
  expect(created.body.status).toBe("ready");
  const listed = (await call("GET", "/goals")).body;
  expect(listed.items.some((g: { goal_id: string }) => g.goal_id === created.body.goal_id)).toBe(true);
  expect((await call("PATCH", `/goals/${created.body.goal_id}`, { status: "archived" })).body.status).toBe("archived");
  expect((await call("DELETE", `/goals/${created.body.goal_id}`)).status).toBe(200);
});

test("budget suggestions, recurring month, and spending ranges answer with empty-safe shapes", async () => {
  expect((await call("GET", "/budgets/suggestions")).body.items).toEqual(expect.any(Array));
  const month = (await call("GET", "/recurring/month")).body;
  expect(month).toMatchObject({ paid: expect.any(Array), due: expect.any(Array), price_changes: expect.any(Array) });
  const spending = (await call("GET", `/analytics/spending?from=${today.slice(0, 7)}-01&to=${today}&include_excluded=true`)).body;
  expect(spending).toMatchObject({ income: expect.any(Number), net: expect.any(Number), excluded_spending: expect.any(Number) });
  const portfolio = (await call("GET", "/investments?range=1M&benchmark=VOO")).body;
  expect(portfolio.movers).toEqual(expect.any(Array));
  expect(portfolio.benchmark === null || portfolio.benchmark.id === "VOO").toBe(true);
});
