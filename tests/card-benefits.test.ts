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
  const uber = platinum.benefits.find((b: { benefit_id: string }) => b.benefit_id === "plat-uber");
  expect(uber.current.status).toBe("unknown");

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
