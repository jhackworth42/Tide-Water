import { expect, test } from "vitest";
import { detectSeries, normalizeMerchant, type CountedTxn } from "@/server/recurring-detect";
import { call } from "./helpers";

const today = "2026-12-29";

function txn(partial: Partial<CountedTxn> & Pick<CountedTxn, "transaction_id" | "txn_date" | "merchant" | "amount">): CountedTxn {
  return {
    account_id: "amex",
    account_name: "Amex",
    merchant_raw: null,
    status: "posted",
    excluded: false,
    include_in_net_worth: true,
    category_id: "subscriptions",
    category_name: "Subscriptions",
    category_kind: "expense",
    ...partial,
  };
}

function monthly(merchant: string, amount: number, account = "amex", months = 4, extra: Partial<CountedTxn> = {}): CountedTxn[] {
  return Array.from({ length: months }, (_, i) => txn({
    transaction_id: `${merchant}-${account}-${i}`,
    account_id: account,
    txn_date: `2026-${String(9 + i).padStart(2, "0")}-08`,
    merchant,
    amount,
    ...extra,
  }));
}

function monthsBack(merchant: string, amount: number, count: number, extra: Partial<CountedTxn> = {}): CountedTxn[] {
  return Array.from({ length: count }, (_, i) => {
    const month = 12 - (count - 1 - i);
    const year = month <= 0 ? 2025 : 2026;
    const mm = month <= 0 ? month + 12 : month;
    return txn({
      transaction_id: `${merchant}-${i}`,
      txn_date: `${year}-${String(mm).padStart(2, "0")}-12`,
      merchant,
      amount,
      ...extra,
    });
  });
}

test("merchant names drop processor prefixes, store numbers, and dates", () => {
  expect(normalizeMerchant("Walmart", "WALMART.COM #4432 12/08")).toBe("walmart");
  expect(normalizeMerchant("SQ *WHOOP")).toBe("whoop");
  expect(normalizeMerchant("Venmo", "VENMO *ADRIENNE BRAUCH")).toBe("venmo adrienne brauch");
  expect(normalizeMerchant("APPLE.COM/BILL")).toBe("apple com bill");
});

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

test("realistic fixtures find the missed live series and keep income to paychecks", () => {
  const rows: CountedTxn[] = [
    ...monthsBack("Walmart", -14.31, 13, { merchant_raw: "WALMART.COM 12/12", category_id: "shopping", category_name: "Shopping" }),
    ...[40, 62, 55, 88].map((amount, i) => txn({
      transaction_id: `wm-groc-${i}`, txn_date: `2026-${String(9 + i).padStart(2, "0")}-19`,
      merchant: "Walmart", merchant_raw: `WALMART #4432`, amount: -amount, category_id: "groceries", category_name: "Groceries",
    })),
    ...monthsBack("Venmo", -1275, 8, {
      merchant_raw: "VENMO *ADRIENNE BRAUCH", category_id: "rent", category_name: "Rent", category_kind: "transfer",
    }),
    ...monthsBack("WHOOP", -30, 6, { merchant_raw: "SQ *WHOOP", category_id: "fitness", category_name: "Fitness" }),
    ...monthsBack("Function Health", -42, 5, { category_id: "medical", category_name: "Medical" }),
    ...monthsBack("iCloud+", -2.99, 6, { merchant_raw: "APPLE.COM/BILL ICLOUD" }),
    ...monthsBack("GEICO", -128, 6, { category_id: "auto", category_name: "Auto", merchant_raw: "GEICO AUTO" }),
    ...monthsBack("Equinox", -54, 6, { category_id: "fitness", category_name: "Fitness" }),
    ...[72, 81, 69, 90, 77, 84].map((amount, i) => txn({
      transaction_id: `util-${i}`, txn_date: `2026-${String(7 + i).padStart(2, "0")}-08`,
      merchant: "Con Edison", amount: -amount, category_id: "utilities", category_name: "Utilities",
    })),
    ...monthsBack("Spotify", -12.99, 6),
    ...monthsBack("Disney+", -21.49, 6),
    ...monthsBack("AT&T", -86.12, 6, { category_id: "internet-phone", category_name: "Internet & phone" }),
    ...monthsBack("Netflix", -17.99, 6),
    ...Array.from({ length: 8 }, (_, i) => txn({
      transaction_id: `anchor-${i}`,
      txn_date: ["2026-09-04", "2026-09-18", "2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13", "2026-11-27", "2026-12-11"][i],
      merchant: "Anchor Labs", merchant_raw: "ANCHOR LABS PAYROLL", amount: 3754.46,
      category_id: "paycheck", category_name: "Paycheck", category_kind: "income", account_id: "checking",
    })),
    ...["2025-10-31", "2025-11-14", "2025-11-28", "2025-12-12", "2025-12-31"].map((date, i) => txn({
      transaction_id: `gusto-${i}`, txn_date: date, merchant: "Gusto", merchant_raw: "GUSTO PAYROLL",
      amount: 2100, category_id: "paycheck", category_name: "Paycheck", category_kind: "income", account_id: "checking",
    })),
    ...monthsBack("Interest", 12.4, 4, { category_id: "other-income", category_name: "Other income", category_kind: "income" }),
    txn({ transaction_id: "coffee-1", txn_date: "2026-10-03", merchant: "Blue Bottle", amount: -6.5, category_id: "coffee", category_name: "Coffee" }),
    txn({ transaction_id: "coffee-2", txn_date: "2026-10-11", merchant: "Blue Bottle", amount: -5.25, category_id: "coffee", category_name: "Coffee" }),
    txn({ transaction_id: "coffee-3", txn_date: "2026-11-02", merchant: "Blue Bottle", amount: -7.1, category_id: "coffee", category_name: "Coffee" }),
  ];
  const found = detectSeries(rows, today);
  const names = found.map((s) => s.name);
  for (const name of ["Walmart", "Venmo", "WHOOP", "Function Health", "iCloud+", "GEICO", "Equinox", "Con Edison", "Spotify", "Disney+", "AT&T", "Netflix", "Anchor Labs"]) {
    expect(names, name).toContain(name);
  }
  expect(found.find((s) => s.name === "Walmart")?.amount).toBe(14.31);
  expect(found.find((s) => s.name === "Venmo")?.item_type).toBe("bill");
  expect(found.find((s) => s.name === "Anchor Labs")?.cadence).toBe("biweekly");
  expect(found.find((s) => s.name === "Gusto")).toMatchObject({ item_type: "income", state: "stopped", last_date: "2025-12-31" });
  expect(found.some((s) => s.name === "Interest")).toBe(false);
  expect(found.filter((s) => s.item_type === "income").map((s) => s.name).sort()).toEqual(["Anchor Labs", "Gusto"]);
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
  const again = (await call("POST", "/recurrings/detect", {})).body;
  expect(again.items.filter((r: { name: string }) => /disney/i.test(r.name))).toHaveLength(1);
  expect((await call("PATCH", `/recurrings/${disney.recurring_id}`, { action: "ignore" })).status).toBe(200);
  const after = (await call("GET", "/recurrings?status=all")).body;
  expect(after.items.some((r: { recurring_id: string }) => r.recurring_id === disney.recurring_id)).toBe(false);
  expect((await call("POST", "/recurrings/detect", {})).body.items.some((r: { name: string }) => /disney/i.test(r.name))).toBe(false);
  expect((await call("GET", "/recurring")).status).toBe(200);
});

test("stopped Gusto has no next date and is left out of monthly income", async () => {
  await call("POST", "/accounts", { account_id: "pay", account_name: "Checking", kind: "cash", balance: 100 });
  for (const date of ["2025-10-31", "2025-11-14", "2025-11-28", "2025-12-12", "2025-12-31"]) {
    await call("POST", "/transactions", {
      account_id: "pay", txn_date: date, merchant: "Gusto Payroll", amount: 2100, category_id: "paycheck",
    });
  }
  for (const date of ["2026-09-04", "2026-09-18", "2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13", "2026-11-27", "2026-12-11", "2026-12-25"]) {
    await call("POST", "/transactions", {
      account_id: "pay", txn_date: date, merchant: "Anchor Labs Payroll", amount: 3754.46, category_id: "paycheck",
    });
  }
  const detected = (await call("POST", "/recurrings/detect", {})).body;
  const gusto = detected.items.find((r: { name: string }) => /gusto/i.test(r.name));
  const anchor = detected.items.find((r: { name: string }) => /anchor labs/i.test(r.name));
  expect(gusto).toMatchObject({ status: "stopped", state: "stopped", next_due_date: null, item_type: "income" });
  expect(anchor).toMatchObject({ status: "active", state: "active", item_type: "income", cadence: "biweekly" });
  expect(detected.totals.income_monthly).toBeGreaterThan(0);
  const stopped = (await call("GET", "/recurrings?status=stopped")).body.items;
  expect(stopped.some((r: { name: string }) => /gusto/i.test(r.name))).toBe(true);
  expect(stopped.every((r: { next_due_date: string | null }) => r.next_due_date == null)).toBe(true);
});
