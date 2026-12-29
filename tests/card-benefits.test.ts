import { beforeAll, expect, test } from "vitest";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
});

const catalog = {
  cards: [
    {
      account_id: "plat",
      name: "Platinum",
      mask: "1001",
      product: "Amex Platinum",
      annual_fee: 895,
      earn_rates: [{ category: "flights", rate: 5 }],
      benefits: [
        {
          id: "plat-digital",
          name: "Digital entertainment",
          amount: 300,
          period: "monthly",
          period_amount: 25,
          eligible_merchants: ["Disney+"],
          enrollment_required: true,
          credit_descriptor_patterns: ["disney.*credit|digital entertainment"],
          merchant_patterns: ["disney"],
          reset: "calendar",
          notes: "Monthly streaming credit",
          source_url: "https://example.com/platinum",
          uncertain: false,
          in_app_only: false,
        },
        {
          id: "plat-uber",
          name: "Uber Cash",
          amount: 200,
          period: "monthly",
          period_amount: 15,
          merchant_patterns: ["uber"],
          credit_descriptor_patterns: ["uber cash"],
          in_app_only: true,
        },
        {
          id: "plat-lulu",
          name: "lululemon",
          amount: 75,
          period: "quarterly",
          period_amount: 75,
          enrollment_required: true,
          merchant_patterns: ["lululemon"],
          credit_descriptor_patterns: ["lululemon credit"],
        },
      ],
    },
    {
      account_id: "delta",
      name: "Delta Blue",
      mask: "2002",
      product: "Delta Blue",
      annual_fee: 0,
      benefits: [],
      earn_rates: [],
    },
  ],
  usage_2026: { ignore: true },
  misrouted: [],
  expiring: [],
  sources: ["fixture"],
};

test("catalog PUT stores benefits and GET computes usage, routing, and missing credits", async () => {
  await call("POST", "/accounts", { account_id: "plat", account_name: "Platinum", kind: "credit", balance: -100 });
  await call("POST", "/accounts", { account_id: "delta", account_name: "Delta Blue", kind: "credit", balance: -40 });
  expect((await call("PUT", "/card-benefits/catalog", catalog)).body).toMatchObject({ stored_cards: 2, stored_benefits: 3 });

  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-04", merchant: "Disney Plus", amount: -18.99 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-06", merchant: "Digital entertainment credit", amount: 18.99 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-02-15", merchant: "lululemon", amount: -128 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-06-16", merchant: "lululemon", amount: -96 });
  for (const date of ["2026-09-08", "2026-10-08", "2026-11-08", "2026-12-08"]) {
    await call("POST", "/transactions", { account_id: "delta", txn_date: date, merchant: "Disney Plus", amount: -18.99, category_id: "subscriptions" });
  }
  await call("POST", "/recurrings/detect", {});

  const data = (await call("GET", "/card-benefits?year=2026")).body;
  const platinum = data.cards.find((c: { account_id: string }) => c.account_id === "plat");
  expect(platinum.annual_fee).toBe(895);
  expect(platinum.net_of_fee).toBe(platinum.annual_credit_value - 895);
  const digital = platinum.benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-digital");
  const december = digital.periods.find((p: { start: string }) => p.start === "2026-12-01");
  expect(december.used).toBe(18.99);
  expect(december.status).toBe("partially_used");
  expect(december.last_credit.date).toBe("2026-12-06");
  expect(december.days_left).toBeGreaterThanOrEqual(0);
  expect(digital.used).toBe(18.99);
  expect(digital.available).toBe(25);
  expect(digital.status).toBe("partially_used");
  const uber = platinum.benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-uber");
  expect(uber.current.status).toBe("unknown");
  expect(uber.status).toBe("unknown");
  expect(data.missing_credits.some((m: { benefit_id: string }) => m.benefit_id === "plat-uber")).toBe(false);

  expect(data.missing_credits.filter((m: { merchant: string }) => /lululemon/i.test(m.merchant)).map((m: { date: string }) => m.date)).toEqual(["2026-02-15", "2026-06-16"]);
  expect(data.routing.some((r: { series_name: string; better_card_name: string }) => /disney/i.test(r.series_name) && /platinum/i.test(r.better_card_name))).toBe(true);

  expect((await call("PATCH", "/card-benefits/plat-digital", { manual_used: 25, dont_care: false })).status).toBe(200);
  const after = (await call("GET", "/card-benefits?year=2026")).body.cards
    .find((c: { account_id: string }) => c.account_id === "plat")
    .benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-digital");
  expect(after.current.used).toBe(25);
  expect(after.current.status).toBe("used");

  const paths = (await call("GET", "/openapi.json")).body.paths;
  expect(paths["/card-benefits/catalog"]).toBeTruthy();
  expect(paths["/card-benefits"]).toBeTruthy();
  expect(paths["/card-benefits/{benefit_id}"]).toBeTruthy();
});

test("catalog accepts inline case flags and side periods, and totals skip other perks", async () => {
  const put = await call("PUT", "/card-benefits/catalog", {
    cards: [{
      account_id: "plat",
      name: "Platinum",
      annual_fee: 895,
      benefits: [
        { id: "cash", name: "Airline credit", amount: 200, period: "annual", period_amount: 200, credit_descriptor_patterns: ["(?i)airline credit"], merchant_patterns: ["(?i)delta"], enrollment_required: true },
        { id: "apple", name: "Apple TV", amount: 120, period: "annual", period_amount: 120, notes: "Apple TV subscription" },
        { id: "ended", name: "Saks", amount: 100, period: "annual", notes: "ended" },
        { id: "once", name: "Global Entry", amount: 120, period: "one_time", period_amount: 120 },
        { id: "clear", name: "CLEAR", amount: 199, period: "every_4_years", period_amount: 199, reset: "2024-01-01" },
        { id: "ride", name: "Ride credit", amount: 10, period: "per_purchase", period_amount: 10 },
        { id: "mapped", name: "Hotel credit", amount: 50, period: "annual", notes: "original period: one_time" },
      ],
    }],
  });
  expect(put.status).toBe(200);
  expect(put.body.stored_benefits).toBe(7);

  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-03-02", merchant: "AIRLINE CREDIT", amount: 200 });
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-04-02", merchant: "Lyft", amount: -8.94 });
  const data = (await call("GET", "/card-benefits?year=2026")).body;
  const card = data.cards.find((c: { account_id: string }) => c.account_id === "plat");
  expect(card.annual_credit_value).toBe(200);
  expect(card.used_ytd).toBe(200);
  const cash = card.benefits.find((b: { benefit_id: string }) => b.benefit_id === "cash");
  expect(cash.used).toBe(200);
  expect(cash.status).toBe("used");
  expect(card.benefits.filter((b: { other_perk: boolean }) => b.other_perk).map((b: { benefit_id: string }) => b.benefit_id).sort()).toEqual(["apple", "clear", "ended", "mapped", "once", "ride"]);
  expect(data.expiring.some((e: { benefit_id: string }) => e.benefit_id !== "cash")).toBe(false);
});

test("missing credits require an unused enrolled period", async () => {
  await call("POST", "/accounts", { account_id: "csr", account_name: "Sapphire Reserve", kind: "credit", balance: -20 });
  await call("PUT", "/card-benefits/catalog", {
    cards: [{
      account_id: "csr",
      name: "Sapphire Reserve",
      annual_fee: 795,
      benefits: [
        {
          id: "csr-travel",
          name: "Travel credit",
          amount: 300,
          period: "annual",
          period_amount: 300,
          enrollment_required: true,
          merchant_patterns: ["lyft|united"],
          credit_descriptor_patterns: ["travel credit"],
        },
        {
          id: "csr-lyft",
          name: "Lyft",
          amount: 120,
          period: "monthly",
          period_amount: 10,
          in_app_only: true,
          enrollment_required: true,
          merchant_patterns: ["lyft"],
          credit_descriptor_patterns: ["lyft credit"],
        },
      ],
    }],
  });
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-01-10", merchant: "Travel credit", amount: 300 });
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-04-02", merchant: "Lyft", amount: -8.94 });
  const data = (await call("GET", "/card-benefits?year=2026")).body;
  expect(data.missing_credits).toEqual([]);
  const lyft = data.cards[0].benefits.find((b: { benefit_id: string }) => b.benefit_id === "csr-lyft");
  expect(lyft.status).toBe("unknown");
});

test("checklist ticks a period and offers redeem from a matching credit", async () => {
  await call("PUT", "/card-benefits/catalog", {
    cards: [{
      account_id: "plat",
      name: "Platinum",
      annual_fee: 895,
      benefits: [
        { id: "plat-walmart", name: "Walmart+", amount: 155, period: "monthly", period_amount: 12.95, kind: "credit", how_to_use: "Pay for Walmart+ with the card.", source_url: "https://example.com/walmart", credit_descriptor_patterns: ["walmart"], merchant_patterns: ["walmart"] },
        { id: "plat-lounge", name: "Centurion Lounge", period: "annual", kind: "lounge", how_to_use: "Show the card at the lounge." },
      ],
    }],
  });
  const before = (await call("GET", "/card-benefits?year=2026")).body.cards[0];
  expect(before.benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-lounge").kind).toBe("lounge");
  expect(before.checklist.some((g: { group: string }) => g.group === "Always-on")).toBe(true);
  expect((await call("PATCH", "/card-benefits/plat-lounge", { period: "2026-01-01", manual_status: "active" })).status).toBe(200);
  const lounge = (await call("GET", "/card-benefits?year=2026")).body.cards[0].benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-lounge");
  expect(lounge.check).toBe("used");
  expect(lounge.manual_status).toBe("active");

  await call("POST", "/accounts", { account_id: "amex", account_name: "Amex", kind: "credit", balance: -10 });
  expect((await call("PUT", "/card-offers", { offers: [
    { id: "fm-10", issuer: "amex", account_id: "amex", merchant: "The Fresh Market", headline: "Spend $50 at The Fresh Market, get $10 back", spend_threshold: 50, reward_amount: 10, expires_at: "2026-12-31" },
    { id: "old", issuer: "amex", merchant: "Old Shop", headline: "Old offer", reward_amount: 5 },
  ] })).status).toBe(200);
  expect((await call("PUT", "/card-offers", { offers: [
    { id: "fm-10", issuer: "amex", account_id: "amex", merchant: "The Fresh Market", headline: "Spend $50 at The Fresh Market, get $10 back", spend_threshold: 50, reward_amount: 10, expires_at: "2026-12-31" },
  ] })).body.stored_offers).toBe(1);
  await call("POST", "/transactions", { account_id: "amex", txn_date: "2026-12-10", merchant: "The Fresh Market", amount: -62 });
  await call("POST", "/transactions", { account_id: "amex", txn_date: "2026-12-12", merchant: "Amex Offer The Fresh Market", amount: 10 });
  const offers = (await call("GET", "/card-offers")).body;
  expect(offers.items.find((o: { id: string }) => o.id === "fm-10").status).toBe("redeemed");
  expect(offers.items.find((o: { id: string }) => o.id === "old").status).toBe("expired");
  expect((await call("GET", "/openapi.json")).body.paths["/card-offers"]).toBeTruthy();
});

test("always-on fields persist, and monthly credits match same-amount merchant credits", async () => {
  const put = await call("PUT", "/card-benefits/catalog", {
    cards: [{
      account_id: "plat",
      name: "Platinum",
      annual_fee: 895,
      benefits: [
        { id: "walmart", name: "Walmart+", amount: 155.4, period: "monthly", period_amount: 12.95, kind: "credit", detectable: "statement", how_to_use: "Pay with the card.", uncertain: false, merchant_patterns: ["walmart"], credit_descriptor_patterns: ["walmart plus credit"] },
        { id: "lulu", name: "lululemon", amount: 300, period: "quarterly", period_amount: 75, kind: "credit", detectable: "statement", enrollment_required: true, merchant_patterns: ["lululemon"], credit_descriptor_patterns: ["lululemon credit"] },
        { id: "lounge", name: "Centurion Lounge", period: "always", kind: "lounge", detectable: "none", how_to_use: "Show the card." },
        { id: "uber", name: "Uber Cash", amount: 200, period: "monthly", period_amount: 15, kind: "credit", detectable: "in_app", in_app_only: true, merchant_patterns: ["uber"], credit_descriptor_patterns: ["uber cash"] },
        { id: "apple", name: "Apple TV/Music", amount: 0, period: "always", kind: "perk", detectable: "none", merchant_patterns: ["apple"] },
      ],
    }, {
      account_id: "csr",
      name: "Sapphire Reserve",
      annual_fee: 795,
      benefits: [
        { id: "edit", name: "The Edit", amount: 500, period: "annual", period_amount: 500, kind: "credit", detectable: "statement", credit_descriptor_patterns: ["the edit|edit credit"], merchant_patterns: ["edit"] },
        { id: "travel", name: "Travel credit", amount: 300, period: "annual", period_amount: 300, kind: "credit", detectable: "statement", credit_descriptor_patterns: ["travel credit"], merchant_patterns: ["united|lyft"] },
      ],
    }],
  });
  expect(put.status).toBe(200);
  const walmartCharge = (await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-08", merchant: "Walmart+", amount: -14.31 })).body;
  const walmartCredit = (await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-10", merchant: "Walmart", amount: 14.31 })).body;
  const luluCredit = (await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-09-27", merchant: "Platinum Lululemon Credit", amount: 75 })).body;
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-02", merchant: "Uber Eats", amount: -22 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-12-03", merchant: "Apple App Store", amount: -9.99 });
  const travelCredit = (await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-03-04", merchant: "Travel credit", amount: 300 })).body;
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-03-02", merchant: "United Airlines", amount: -40 });

  const data = (await call("GET", "/card-benefits?year=2026")).body;
  const plat = data.cards.find((c: { account_id: string }) => c.account_id === "plat");
  const walmart = plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "walmart");
  const december = walmart.periods.find((p: { start: string }) => p.start === "2026-12-01");
  expect(walmart.kind).toBe("credit");
  expect(walmart.how_to_use).toBe("Pay with the card.");
  expect(walmart.detectable).toBe("statement");
  expect(december.used).toBe(14.31);
  expect(december.available).toBe(14.31);
  expect(december.matched_transaction_ids).toEqual([walmartCredit.transaction_id]);
  const lulu = plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "lulu");
  const q3 = lulu.periods.find((p: { start: string }) => p.start === "2026-07-01");
  expect(q3.used).toBe(75);
  expect(q3.matched_transaction_ids).toEqual([luluCredit.transaction_id]);
  const lounge = plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "lounge");
  expect(lounge.kind).toBe("lounge");
  expect(lounge.period).toBe("always");
  expect(lounge.annual_value).toBe(0);
  expect(plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "uber").status).toBe("unknown");
  expect(data.missing_credits.some((m: { merchant: string }) => /uber|apple|united/i.test(m.merchant))).toBe(false);

  const csr = data.cards.find((c: { account_id: string }) => c.account_id === "csr");
  const edit = csr.benefits.find((b: { benefit_id: string }) => b.benefit_id === "edit");
  expect(edit.used).toBe(0);
  expect(edit.periods[0].matched_transaction_ids).toEqual([]);
  const travel = csr.benefits.find((b: { benefit_id: string }) => b.benefit_id === "travel");
  expect(travel.periods[0].matched_transaction_ids).toContain(travelCredit.transaction_id);
  expect(edit.periods[0].matched_transaction_ids).not.toContain(travelCredit.transaction_id);
  expect(walmartCharge.transaction_id).toBeTruthy();
});

test("period lag, Walmart charges, dining overflow, and missing-credit dedupe", async () => {
  await call("PUT", "/card-benefits/catalog", {
    cards: [{
      account_id: "plat",
      name: "Platinum",
      annual_fee: 895,
      benefits: [
        { id: "resy", name: "Resy", amount: 400, period: "quarterly", period_amount: 100, kind: "credit", detectable: "statement", merchant_patterns: ["resy"], credit_descriptor_patterns: ["resy"] },
        { id: "walmart", name: "Walmart+", amount: 155.4, period: "monthly", period_amount: 12.95, kind: "credit", detectable: "statement", merchant_patterns: ["walmart\\+"], credit_descriptor_patterns: ["walmart plus"] },
        { id: "airbnb", name: "Airbnb Experiences", amount: 0, period: "annual", period_amount: 0, kind: "credit", detectable: "statement", notes: "conditional", merchant_patterns: ["airbnb"], credit_descriptor_patterns: ["airbnb"] },
      ],
    }, {
      account_id: "csr",
      name: "Sapphire Reserve",
      annual_fee: 795,
      benefits: [
        { id: "dining", name: "Dining credit", amount: 300, period: "semiannual", period_amount: 150, kind: "credit", detectable: "statement", merchant_patterns: ["dining"], credit_descriptor_patterns: ["dining credit"] },
      ],
    }],
  });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-02-10", merchant: "Resy", amount: -100 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-02-12", merchant: "Resy Credit", amount: 100 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-05-12", merchant: "Resy", amount: -100 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-05-14", merchant: "Resy Credit", amount: 93.38 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-06-06", merchant: "Resy Credit", amount: 4.4 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-06-07", merchant: "Resy Credit", amount: 2.22 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-09-28", merchant: "Resy", amount: -100 });
  const q3Credit = (await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-10-02", merchant: "Resy Credit", amount: 100 })).body;
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-10-03", merchant: "Resy", amount: -100 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-10-04", merchant: "Resy Credit", amount: 79.29 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-10-31", merchant: "Resy Credit", amount: 20.71 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-02-08", merchant: "Walmart", amount: -12.95 });
  const febCredit = (await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-02-09", merchant: "Walmart", amount: 12.95 })).body;
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-01-12", merchant: "Airbnb", amount: -40 });
  await call("POST", "/transactions", { account_id: "plat", txn_date: "2026-03-12", merchant: "Airbnb", amount: -55 });
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-04-10", merchant: "DINING CREDIT $300/YEAR", amount: 150 });
  await call("POST", "/transactions", { account_id: "csr", txn_date: "2026-06-30", merchant: "DINING CREDIT $300/YEAR", amount: 150 });

  const data = (await call("GET", "/card-benefits?year=2026")).body;
  const plat = data.cards.find((c: { account_id: string }) => c.account_id === "plat");
  const resy = plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "resy");
  expect(resy.periods.map((p: { used: number }) => p.used)).toEqual([100, 100, 100, 100]);
  expect(resy.used_ytd).toBe(400);
  expect(resy.periods[2].matched_transaction_ids).toContain(q3Credit.transaction_id);
  const walmart = plat.benefits.find((b: { benefit_id: string }) => b.benefit_id === "walmart");
  expect(walmart.periods.find((p: { start: string }) => p.start === "2026-02-01").matched_transaction_ids).toContain(febCredit.transaction_id);
  const dining = data.cards.find((c: { account_id: string }) => c.account_id === "csr").benefits.find((b: { benefit_id: string }) => b.benefit_id === "dining");
  expect(dining.periods.map((p: { used: number }) => p.used)).toEqual([150, 150]);
  expect(dining.used_ytd).toBe(300);
  expect(data.missing_credits.filter((m: { benefit_id: string }) => m.benefit_id === "airbnb")).toEqual([]);
  const keys = data.missing_credits.map((m: { benefit_id: string; period_start: string }) => `${m.benefit_id}|${m.period_start}`);
  expect(new Set(keys).size).toBe(keys.length);
  expect(data.missing_credits.every((m: { period_start: string; period_end: string; charge: unknown }) => m.period_start && m.period_end && m.charge)).toBe(true);
});
