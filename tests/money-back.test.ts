import { beforeAll, expect, test } from "vitest";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
  await call("POST", "/accounts", { account_id: "chk", account_name: "Checking", kind: "cash", balance: 1000 });
});

test("money-back routes are listed and detection ignores excluded copies", async () => {
  const paths = (await call("GET", "/openapi.json")).body.paths;
  for (const path of ["/money-back/findings", "/trials", "/price-watch", "/price-watch/{watch_id}/check", "/settlements"]) {
    expect(paths[path], path).toBeTruthy();
  }
  await call("POST", "/transactions", { transaction_id: "dup-a", account_id: "chk", txn_date: "2026-12-01", merchant: "Corner Market", amount: -18.4 });
  await call("POST", "/transactions", { transaction_id: "dup-b", account_id: "chk", txn_date: "2026-12-02", merchant: "Corner Market", amount: -18.4 });
  await call("POST", "/transactions", { transaction_id: "dup-copy", account_id: "chk", txn_date: "2026-12-02", merchant: "Corner Market", amount: -18.4, excluded: true });
  const findings = (await call("GET", "/money-back/findings")).body.items.filter((row: { kind: string }) => row.kind === "duplicate");
  expect(findings).toHaveLength(1);
  expect(findings[0].transaction_ids).toHaveLength(2);
  expect(findings[0].amount).toBe(18.4);

  const recovered = await call("PATCH", `/money-back/findings/${findings[0].finding_id}`, { status: "recovered", recovered: 18.4 });
  expect(recovered.status).toBe(200);
  const again = await call("PATCH", `/money-back/findings/${findings[0].finding_id}`, { status: "recovered", recovered: 18.4 });
  expect(again.status).toBe(200);
  const savings = (await call("GET", "/grok-savings")).body.items.filter((row: { type: string; action: string }) => row.type === "refund" && row.action.includes("Corner Market"));
  expect(savings).toHaveLength(1);
  expect(savings[0].one_time_value_usd).toBe(18.4);
});

test("duplicate and return-window rules drop transfers, small charges, and restaurants", async () => {
  await call("POST", "/accounts", { account_id: "card-b", account_name: "Other card", kind: "credit", balance: -10 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-10", merchant: "Coinbase", amount: -200 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-11", merchant: "Coinbase", amount: -200 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-10", merchant: "Cafe", amount: -4 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-11", merchant: "Cafe", amount: -4 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-10", merchant: "Bookshop", amount: -22 });
  await call("POST", "/transactions", { account_id: "card-b", txn_date: "2026-12-11", merchant: "Bookshop", amount: -22 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-01", merchant: "Refunded Shop", amount: -40 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-02", merchant: "Refunded Shop", amount: -40 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-08", merchant: "Refunded Shop", amount: 40 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-04", merchant: "Quiet Shop", amount: -30 });
  await call("POST", "/transactions", { account_id: "chk", txn_date: "2026-12-05", merchant: "Quiet Shop", amount: -30 });
  await call("PATCH", "/money-back/duplicate-rules", { merchant: "Quiet Shop", never_duplicate: true });

  const today = (await call("GET", "/settings")).body.today as string;
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() - 26);
  const purchase = soon.toISOString().slice(0, 10);
  await call("POST", "/transactions", { account_id: "chk", txn_date: purchase, merchant: "Amazon", amount: -45, category_id: "shopping" });
  await call("POST", "/transactions", { account_id: "chk", txn_date: purchase, merchant: "Amazon", amount: -12, category_id: "shopping" });
  await call("POST", "/transactions", { account_id: "chk", txn_date: purchase, merchant: "Corner Bistro", amount: -45, category_id: "restaurants" });
  await call("POST", "/transactions", { account_id: "chk", txn_date: purchase, merchant: "Neighborhood Shop", amount: -45, category_id: "shopping" });

  const findings = (await call("GET", "/money-back/findings")).body.items as { kind: string; merchant: string; status: string }[];
  const open = findings.filter((row) => row.status === "open");
  expect(open.filter((row) => row.kind === "duplicate").map((row) => row.merchant)).toEqual([]);
  expect(open.filter((row) => row.kind === "return_window").map((row) => row.merchant).sort()).toEqual(["Amazon", "Neighborhood Shop"]);
});

test("trials, price checks, and settlements stay empty until posted", async () => {
  expect((await call("GET", "/trials")).body.items).toEqual([]);
  expect((await call("GET", "/price-watch")).body.items).toEqual([]);
  expect((await call("GET", "/settlements")).body.items).toEqual([]);
  expect((await call("GET", "/money-back/return-windows")).body.items.map((row: { merchant: string; days: number }) => `${row.merchant}:${row.days}`)).toEqual([
    "amazon:30", "apple:14", "costco:90", "lululemon:30", "target:90",
  ]);

  await call("POST", "/trials", { service: "Streamly", started_on: "2026-12-20", ends_on: "2027-01-02", price_after: 12, card: "1001" });
  const trials = (await call("GET", "/trials")).body.items;
  expect(trials[0].ending_soon).toBe(true);

  const watch = await call("POST", "/price-watch", { kind: "flight", airline: "United", route: "SFO-JFK", price_paid: 420, changeable: true, basic_economy: false });
  const id = watch.body.items[0].watch_id;
  const checked = await call("POST", `/price-watch/${id}/check`, { price: 360 });
  expect(checked.body.items[0].savings).toBe(60);
  expect(checked.body.items[0].action).toMatch(/credit/);

  await call("POST", "/settlements", { name: "Example settlement", deadline: "2027-03-01", estimated_payout: 20, status: "candidate" });
  expect((await call("GET", "/settlements")).body.items).toHaveLength(1);
});
