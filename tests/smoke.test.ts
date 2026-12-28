import { expect, test } from "vitest";
import { routes } from "@/server/api/routes";
import { EXAMPLES } from "@/server/ask";
import { call } from "./helpers";

test("every parameterless GET endpoint answers on sample data", async () => {
  for (const r of routes.filter((x) => x.method === "GET" && !x.path.includes("{"))) {
    expect((await call("GET", r.path)).status, r.path).toBe(200);
  }
});

test("the dashboard agrees with the accounts behind it", async () => {
  const [overview, accounts, investments] = [
    (await call("GET", "/overview")).body, (await call("GET", "/accounts")).body.items, (await call("GET", "/investments")).body,
  ];
  const net = accounts.reduce((s: number, a: { net_value: number }) => s + a.net_value, 0);
  expect(overview.net_worth.net_worth).toBeCloseTo(net, 1);
  expect(overview.net_worth.points.at(-1).net).toBeCloseTo(net, 1);
  const allocated = investments.allocation.by_class.reduce((s: number, a: { value: number }) => s + a.value, 0);
  expect(allocated).toBeCloseTo(investments.total_value, 0);
});

test("questions reach the right query with the right filters", async () => {
  for (const question of EXAMPLES) {
    expect((await call("POST", "/ask", { question })).body.intent, question).not.toBe("unknown");
  }
  const cases: [string, string, Record<string, string>][] = [
    ["how much at starbucks last month", "merchant_spending", { merchant: "Starbucks" }],
    ["average grocery spending", "average_spending", { category: "Groceries" }],
    ["how much cash do I have", "balance", {}],
    ["balance of high-yield savings", "balance", { account: "High-Yield Savings" }],
    ["nvidia position", "holding", { asset: "NVDA" }],
    ["what did I sell this year", "trades", {}],
    ["how much did I save last month", "savings", {}],
    ["who won the game", "unknown", {}],
  ];
  for (const [question, intent, understood] of cases) {
    const { body } = await call("POST", "/ask", { question });
    expect(body.intent, question).toBe(intent);
    expect(body.understood, question).toMatchObject(understood);
  }
});

test("clearing the sample leaves nothing behind and does not come back", async () => {
  const { body } = await call("POST", "/data/clear-sample", {});
  expect(body).toMatchObject({ accounts: 0, transactions: 0, trades: 0, cash_flows: 0, positions: 0, balances: 0, has_sample: false });
  for (const r of routes.filter((x) => x.method === "GET" && !x.path.includes("{"))) {
    expect((await call("GET", r.path)).status, `${r.path} with no data`).toBe(200);
  }
  expect((await call("GET", "/accounts")).body.items).toEqual([]);
  expect((await call("GET", "/categories")).body.items.length).toBeGreaterThan(20);
});

test("sample data reloads around edited rows and deleted categories", async () => {
  await call("POST", "/data/reload-sample", {});
  const edit = async (path: string, body: object) => expect((await call("PATCH", path, body)).status, path).toBe(200);
  await edit("/recurring/sample-rec-1", { status: "paused" });
  await edit(`/rules/${(await call("GET", "/rules")).body.items[0].rule_id}`, { priority: 5 });
  await edit("/card-credits/sample-credit-2", { amount_used: 10 });
  expect((await call("PUT", "/budgets", { category_id: "groceries", month: (await call("GET", "/budgets")).body.month, amount: 777, rollover: false })).status).toBe(200);
  for (const id of ["coffee", "groceries"]) expect((await call("DELETE", `/categories/${id}`)).status).toBe(200);
  await call("POST", "/data/clear-sample", {});
  const { status, body } = await call("POST", "/data/reload-sample", {});
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.sample_accounts).toBe(12);
  expect((await call("GET", "/recurring")).body.items.find((r: { recurring_id: string }) => r.recurring_id === "sample-rec-1").status).toBe("paused");
});
