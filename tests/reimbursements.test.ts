import { expect, test } from "vitest";
import { call } from "./helpers";

async function series(merchant: string, amount: number, dates: string[], category = "internet-phone") {
  await call("POST", "/accounts", { account_id: `${merchant}-acct`, account_name: merchant, kind: "credit", balance: -20 });
  for (const date of dates) {
    await call("POST", "/transactions", {
      account_id: `${merchant}-acct`, txn_date: date, merchant, amount, category_id: category,
    });
  }
}

test("AT&T and Xfinity default to reimbursable and charges become due items", async () => {
  await series("AT&T", -86.12, ["2026-09-16", "2026-10-16", "2026-11-16", "2026-12-16"]);
  await series("Xfinity", -75, ["2026-09-11", "2026-10-11", "2026-11-11", "2026-12-11"]);
  await series("Spotify", -12.99, ["2026-09-12", "2026-10-12", "2026-11-12", "2026-12-12"], "subscriptions");
  expect((await call("POST", "/recurrings/detect", {})).status).toBe(200);
  const listed = (await call("GET", "/recurrings?status=all")).body.items as { name: string; recurring_id: string; reimbursable: boolean; reimburser: string | null }[];
  const att = listed.find((r) => /at&t/i.test(r.name));
  const xfinity = listed.find((r) => /xfinity/i.test(r.name));
  const spotify = listed.find((r) => /spotify/i.test(r.name));
  expect(att).toMatchObject({ reimbursable: true, reimburser: "Anchorage" });
  expect(xfinity).toMatchObject({ reimbursable: true, reimburser: "Anchorage" });
  expect(spotify?.reimbursable).toBe(false);

  const due = (await call("GET", "/reimbursements?status=due")).body;
  expect(due.items.filter((i: { series_name: string }) => /at&t|xfinity/i.test(i.series_name)).length).toBeGreaterThanOrEqual(8);
  expect(due.totals.due).toBeGreaterThan(0);
  expect((await call("GET", "/transactions?reimbursable=true")).body.items.every((t: { merchant: string }) => /at&t|xfinity/i.test(t.merchant))).toBe(true);

  const first = due.items.find((i: { series_name: string }) => /at&t/i.test(i.series_name));
  expect((await call("PATCH", `/reimbursements/${first.reimbursement_id}`, { status: "submitted", note: "December report", report_id: "EXP-12" })).status).toBe(200);
  const submitted = (await call("GET", "/reimbursements?status=submitted")).body.items.find((i: { reimbursement_id: string }) => i.reimbursement_id === first.reimbursement_id);
  expect(submitted).toMatchObject({ status: "submitted", note: "December report", report_id: "EXP-12" });
  expect(submitted.submitted_at).toBeTruthy();
});

test("an Anchorage deposit reimburses submitted items, and a manual link works", async () => {
  const submitted = (await call("GET", "/reimbursements?status=submitted")).body.items[0];
  expect(submitted).toBeTruthy();
  await call("POST", "/accounts", { account_id: "checking-rmb", account_name: "Checking", kind: "cash", balance: 500 });
  const deposit = (await call("POST", "/transactions", {
    account_id: "checking-rmb", txn_date: "2026-12-20", merchant: "Anchorage Digital", amount: submitted.amount,
  })).body;
  const matched = (await call("POST", "/reimbursements/match", {})).body;
  const paid = matched.items.find((i: { reimbursement_id: string }) => i.reimbursement_id === submitted.reimbursement_id);
  expect(paid).toMatchObject({ status: "reimbursed", deposit_transaction_id: deposit.transaction_id });

  const due = (await call("GET", "/reimbursements?status=due")).body.items.find((i: { series_name: string }) => /xfinity/i.test(i.series_name));
  await call("PATCH", `/reimbursements/${due.reimbursement_id}`, { status: "submitted" });
  const other = (await call("POST", "/transactions", {
    account_id: "checking-rmb", txn_date: "2026-12-22", merchant: "Manual reimbursement", amount: due.amount,
  })).body;
  const linked = (await call("POST", "/reimbursements/match", {
    deposit_transaction_id: other.transaction_id, reimbursement_ids: [due.reimbursement_id],
  })).body.items.find((i: { reimbursement_id: string }) => i.reimbursement_id === due.reimbursement_id);
  expect(linked).toMatchObject({ status: "reimbursed", deposit_transaction_id: other.transaction_id });
});

test("savings flags and stored opportunities can be listed, finished, and dismissed", async () => {
  await series("Netflix", -15.49, ["2026-09-05", "2026-10-05", "2026-11-05"], "subscriptions");
  await call("POST", "/transactions", { account_id: "Netflix-acct", txn_date: "2026-12-05", merchant: "Netflix", amount: -17.99, category_id: "subscriptions" });
  await series("Disney Plus", -21.49, ["2026-09-08", "2026-10-08", "2026-11-08", "2026-12-08"], "subscriptions");
  await call("POST", "/recurrings/detect", {});
  const netflix = (await call("GET", "/recurrings?status=all")).body.items.find((r: { name: string }) => /netflix/i.test(r.name));
  await call("PATCH", `/recurrings/${netflix.recurring_id}`, { unused: true });

  const open = (await call("GET", "/opportunities?status=open")).body;
  expect(open.items.some((i: { title: string }) => /netflix costs more/i.test(i.title))).toBe(true);
  expect(open.items.some((i: { title: string }) => /overlaps/i.test(i.title) && /netflix|disney/i.test(i.title))).toBe(true);
  expect(open.items.some((i: { title: string }) => /unused/i.test(i.title))).toBe(true);
  expect(open.totals.monthly).toBeGreaterThan(0);
  expect(open.totals.annual).toBeCloseTo(open.totals.monthly * 12, 1);

  const created = (await call("POST", "/opportunities", {
    series_id: netflix.recurring_id, title: "Spotify Duo split saves $X", detail: "Share the plan.", est_monthly_savings: 6, action_url: "https://example.com/spotify",
  })).body;
  expect(created.title).toMatch(/Spotify Duo/);
  expect((await call("PATCH", `/opportunities/${created.opportunity_id}`, { status: "done" })).body.status).toBe("done");
  const flag = open.items.find((i: { source: string }) => i.source === "detected");
  expect((await call("PATCH", `/opportunities/${flag.opportunity_id}`, { status: "dismissed" })).body.status).toBe("dismissed");
  expect((await call("GET", "/openapi.json")).status).toBe(200);
  const paths = (await call("GET", "/openapi.json")).body.paths;
  expect(paths["/reimbursements"]).toBeTruthy();
  expect(paths["/reimbursements/{reimbursement_id}"]).toBeTruthy();
  expect(paths["/reimbursements/match"]).toBeTruthy();
  expect(paths["/opportunities"]).toBeTruthy();
  expect(paths["/opportunities/{opportunity_id}"]).toBeTruthy();
});
