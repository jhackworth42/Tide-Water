import { expect, test } from "vitest";
import { detectSeries, normalizeMerchant, type CountedTxn } from "@/server/recurring-detect";
import { call } from "./helpers";

const today = "2026-12-29";

function txn(partial: Partial<CountedTxn> & Pick<CountedTxn, "transaction_id" | "txn_date" | "merchant" | "amount">): CountedTxn {
  return {
    account_id: "amex",
    account_name: "Amex",
    status: "posted",
    excluded: false,
    include_in_net_worth: true,
    category_id: "subscriptions",
    category_name: "Subscriptions",
    category_kind: "expense",
    ...partial,
  };
}

function monthly(merchant: string, amount: number, account = "amex", months = 4): CountedTxn[] {
  return Array.from({ length: months }, (_, i) => txn({
    transaction_id: `${merchant}-${account}-${i}`,
    account_id: account,
    txn_date: `2026-${String(9 + i).padStart(2, "0")}-08`,
    merchant,
    amount,
  }));
}

test("duplicate excluded accounts and pending copies do not create two series", () => {
  const rows = [
    ...monthly("Disney+", -21.49, "amex"),
    ...monthly("Disney+", -21.49, "amex-dup").map((r) => ({ ...r, include_in_net_worth: false })),
    txn({ transaction_id: "pending", txn_date: "2026-12-08", merchant: "Disney+", amount: -21.49, status: "pending" }),
    ...monthly("Walmart", -14.31, "amex"),
    ...monthly("Walmart", -14.31, "amex-dup").map((r) => ({ ...r, include_in_net_worth: false })),
    ...monthly("Spotify", -12.99, "amex"),
  ];
  const found = detectSeries(rows, today);
  expect(found.filter((s) => normalizeMerchant(s.name).includes("disney"))).toHaveLength(1);
  expect(found.filter((s) => normalizeMerchant(s.name).includes("walmart"))).toHaveLength(1);
  expect(found.some((s) => normalizeMerchant(s.name).includes("spotify"))).toBe(true);
});

test("rent, gusto income, and a missed series are classified", () => {
  const rent = [0, 1, 2, 3].map((i) => txn({
    transaction_id: `rent-${i}`,
    txn_date: `2026-${String(9 + i).padStart(2, "0")}-01`,
    merchant: "Venmo Adrienne Brauch",
    amount: -1275,
    category_id: "rent",
    category_name: "Rent",
  }));
  const pay = [0, 1, 2, 3].map((i) => txn({
    transaction_id: `pay-${i}`,
    txn_date: `2026-${String(9 + i).padStart(2, "0")}-15`,
    merchant: "Gusto Payroll",
    amount: 3200,
    category_id: "paycheck",
    category_name: "Paycheck",
    category_kind: "income",
  }));
  const wire = [0, 1, 2].map((i) => txn({
    transaction_id: `wire-${i}`,
    txn_date: `2026-${String(9 + i).padStart(2, "0")}-20`,
    merchant: "First Citizens wire Variant",
    amount: 5000,
    category_kind: "income",
  }));
  const old = [0, 1, 2].map((i) => txn({
    transaction_id: `old-${i}`,
    txn_date: `2026-${String(3 + i).padStart(2, "0")}-04`,
    merchant: "Old Gym",
    amount: -40,
  }));
  const found = detectSeries([...rent, ...pay, ...wire, ...old], today);
  expect(found.find((s) => s.name.includes("Adrienne"))?.item_type).toBe("bill");
  expect(found.find((s) => s.name.includes("Gusto"))?.item_type).toBe("income");
  expect(found.some((s) => /variant|first citizens/i.test(s.name))).toBe(false);
  expect(found.find((s) => s.name === "Old Gym")?.state).toBe("stopped");
});

test("a sold-style fixture is not required, and recurrings API tracks then ignores", async () => {
  await call("POST", "/accounts", { account_id: "card", account_name: "Card", kind: "credit", balance: -20 });
  for (const [i, date] of ["2026-09-08", "2026-10-08", "2026-11-08", "2026-12-08"].entries()) {
    await call("POST", "/transactions", { account_id: "card", txn_date: date, merchant: "Disney Plus", amount: -21.49, category_id: "subscriptions" });
    void i;
  }
  expect((await call("GET", "/recurrings?status=all")).body.items.some((r: { name: string }) => /disney/i.test(r.name))).toBe(false);
  expect((await call("POST", "/recurrings/detect", {})).status).toBe(200);
  const list = (await call("GET", "/recurrings?status=all")).body;
  const disney = list.items.find((r: { name: string }) => /disney/i.test(r.name));
  expect(disney).toBeTruthy();
  expect(disney.times_seen).toBeGreaterThanOrEqual(3);
  expect((await call("PATCH", `/recurrings/${disney.recurring_id}`, { action: "ignore" })).status).toBe(200);
  const after = (await call("GET", "/recurrings?status=all")).body;
  expect(after.items.some((r: { recurring_id: string }) => r.recurring_id === disney.recurring_id)).toBe(false);
  expect((await call("GET", "/recurring")).status).toBe(200);
});
