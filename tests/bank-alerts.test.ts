import { describe, expect, it } from "vitest";
import { bankAlerts, shiftBusinessDays, type BankAccount, type AlertSettings, type Payment } from "@/lib/bank-alerts";
import { call } from "./helpers";
import { dayOfMonth } from "@/lib/dates";

const today = "2026-12-28";
const bank = (fields: Partial<BankAccount> = {}): BankAccount => ({
  account_id:"checking", name:"Checking", kind:"cash", account_type:"checking",
  balance:1200, balance_date:today, active:true, next_due_date:null, due_date_estimated:false, statement_balance:null,
  minimum_payment:null, ...fields,
});
const card = (fields: Partial<BankAccount> = {}) => bank({account_id:"card", name:"Card", kind:"credit",
  next_due_date:"2027-01-04", due_date_estimated:true, statement_balance:900, balance:1000, minimum_payment:30, ...fields});
const settings: AlertSettings = {buffer:500, lead_business_days:7, cards:[{card_id:"card",
  funding_account_id:"checking", basis:"statement", handled_date:null}]};
const bill = (fields: Partial<Payment> = {}): Payment => ({id:"bill",name:"Bill",date:"2027-01-05",
  account_id:"checking",amount:600,source:"recurring",...fields});

describe("Payment watch", () => {
  it("uses weekday lead time across weekends", () => {
    expect(shiftBusinessDays(today, 7)).toBe("2027-01-06");
    expect(shiftBusinessDays("2027-01-04", -5)).toBe(today);
  });
  it("warns before a combined shortfall even if the current bank balance looks fine", () => {
    const result = bankAlerts([bank(),card()], [bill()],settings,today);
    expect(result.alerts[0]).toMatchObject({kind:"shortfall",amount:800,projected:-300,date:"2027-01-04"});
    expect(result.alerts[0].payments).toHaveLength(2);
  });
  it("doesn't count card purchases or future paychecks in the bank forecast", () => {
    const result = bankAlerts([bank(),card()], [bill({account_id:"card"})],settings,today);
    expect(result.alerts[0]).toMatchObject({kind:"buffer",amount:200,projected:300});
  });
  it("flags unmapped card payments and unknown amounts, without silently assuming checking", () => {
    expect(bankAlerts([bank(),card()],[],{...settings,cards:[]},today).alerts[0]).toMatchObject({kind:"unassigned",amount:900});
    expect(bankAlerts([bank(),card({statement_balance:null})],[],settings,today).alerts[0]).toMatchObject({kind:"unknown_amount",amount:null});
  });
  it("honors an explicitly handled date but not a past date, and skips card duplicate recurring mode", () => {
    const config = (handled_date: string|null, basis:"statement"|"recurring" = "statement") => ({...settings,cards:[{...settings.cards[0],handled_date,basis}]});
    expect(bankAlerts([bank(),card()],[],config("2027-01-04"),today).alerts).toHaveLength(0);
    expect(bankAlerts([bank(),card()],[],config("2026-12-04"),today).alerts).toHaveLength(1);
    expect(bankAlerts([bank(),card()],[],config(null,"recurring"),today).alerts).toHaveLength(0);
  });
  it("flags unknown balances without projecting from a fake zero, and stale balance dates", () => {
    expect(bankAlerts([bank({balance_date:null})],[bill()],settings,today).alerts.map(a=>a.kind)).toEqual(["stale"]);
    expect(bankAlerts([bank({balance_date:"2026-12-25"})],[],settings,today).alerts[0].kind).toBe("stale");
  });
  it("isolates funds by bank account instead of relying on aggregate cash", () => {
    const result = bankAlerts([bank(),bank({account_id:"savings", name:"Savings", account_type:"savings", balance:100000}),card()], [bill()],settings,today);
    expect(result.alerts[0]).toMatchObject({account_id:"checking",kind:"shortfall",amount:800});
  });
});
it("persists card funding via authenticated API and returns payment alerts", async () => {
  await call("POST","/data/clear-sample",{});
  const d = (await call("GET","/settings")).body.today;
  await call("POST","/accounts",{account_id:"risk-chk",account_name:"Checking",kind:"cash",balance:1000});
  await call("POST","/accounts",{account_id:"risk-card",account_name:"Card",kind:"credit",balance:1200,due_day:dayOfMonth(d),statement_balance:1200});
  const result = await call("PATCH","/bank-alerts/settings",{buffer:500,lead_business_days:7,card:{card_id:"risk-card",funding_account_id:"risk-chk",basis:"statement",handled_date:null}});
  expect(result.status).toBe(200);
  expect(result.body.alerts).toContainEqual(expect.objectContaining({kind:"shortfall",account_id:"risk-chk",amount:700}));
  expect((await call("GET","/bank-alerts")).body.settings.cards[0].funding_account_id).toBe("risk-chk");
  expect((await call("PATCH","/bank-alerts/settings",{card:{card_id:"risk-card",funding_account_id:"missing",basis:"statement",handled_date:null}})).status).toBe(400);
  expect((await call("GET","/bank-alerts", undefined, { authorization: "Bearer nope" })).status).toBe(401);
  expect((await call("GET","/bank-alerts")).body.settings).toMatchObject({ buffer: 500, lead_business_days: 7 });
  const cardPayment = (await call("GET","/bank-alerts")).body.payments.find((p: { source: string }) => p.source === "card");
  expect(cardPayment).toMatchObject({ date_estimated: true, amount_source: "recorded_statement" });
  await call("PATCH", "/accounts/risk-card", { next_payment_due_date: d, minimum_payment: 35 });
  const issuer = (await call("GET", "/accounts/risk-card")).body;
  expect(issuer).toMatchObject({ next_due_date: d, due_date_estimated: false, minimum_payment: 35 });
  const issuerPayment = (await call("GET", "/bank-alerts")).body.payments.find((p: { source: string }) => p.source === "card");
  expect(issuerPayment).toMatchObject({ date: d, date_estimated: false });
});
