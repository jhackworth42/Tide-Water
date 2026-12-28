import { beforeAll, expect, test } from "vitest";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
  await call("POST", "/accounts", { account_id: "fid", account_name: "Brokerage", kind: "investment", balance: 1000 });
  await call("POST", "/accounts", { account_id: "emp", account_name: "Workplace plan", kind: "investment", balance: 500 });
  await call("POST", "/accounts", { account_id: "van", account_name: "Manual 401k", kind: "investment", balance: 200 });
  await call("POST", "/sync/batch", {
    source: "test",
    positions: [
      { snapshot_key: "p1", snapshot_date: "2026-12-01", account_id: "fid", asset: "VTI", asset_name: "Total market", quantity: 2, price: 400, value_usd: 800, cost_basis_usd: 700 },
      { snapshot_key: "p2", snapshot_date: "2026-12-01", account_id: "emp", asset: "FXAIX", asset_name: "500 index", quantity: 1, price: 300, value_usd: 300, cost_basis_usd: 250 },
    ],
    trades: [
      { trade_key: "t1", account_id: "fid", trade_date: "2026-11-01", asset: "VTI", side: "buy", quantity: 2, price: 350, notional_usd: 700 },
      { trade_key: "t2", account_id: "fid", trade_date: "2026-12-02", asset: "VTI", side: "sell", quantity: 1, price: 400, notional_usd: 400 },
    ],
    cash_flows: [
      { flow_key: "d1", account_id: "fid", flow_date: "2026-12-10", flow_type: "dividend", asset: "VTI", amount: 12 },
    ],
  });
});

test("portfolio total follows balances and names unallocated and balance-only accounts", async () => {
  const p = (await call("GET", "/investments?range=1M")).body;
  expect(p.total_value).toBe(1700);
  expect(p.holdings_value).toBe(1100);
  expect(p.unallocated).toBe(600);
  const emp = p.accounts.find((a: { account_id: string }) => a.account_id === "emp");
  const van = p.accounts.find((a: { account_id: string }) => a.account_id === "van");
  expect(emp).toMatchObject({ coverage: "partial", holdings_value: 300, unallocated: 200 });
  expect(van).toMatchObject({ coverage: "balance_only", holdings_value: 0, unallocated: 200 });
  const allocated = p.allocation.by_class.reduce((s: number, a: { value: number }) => s + a.value, 0);
  expect(allocated).toBeCloseTo(p.total_value, 0);
  expect(p.allocation.by_class.some((s: { label: string }) => /unallocated|balance only/i.test(s.label))).toBe(true);
  expect(p.allocation.by_sector.length).toBeGreaterThan(0);
  expect(p.income_total).toBe(12);
  expect(p.realized_gain).toBe(50);
  expect(p.recent_trades.length).toBeGreaterThan(0);
});

test("holdings report a share of the portfolio balance", async () => {
  const items = (await call("GET", "/holdings")).body.items;
  const vti = items.find((h: { asset: string }) => h.asset === "VTI");
  expect(vti.portfolio_weight).toBeCloseTo(800 / 1700, 4);
  expect(vti.sector).toBe("US total market");
});

test("securities consolidate positions and leave missing buy history unlabeled as trades", async () => {
  const book = (await call("GET", "/investments/securities")).body;
  const vti = book.items.find((s: { symbol: string }) => s.symbol === "VTI");
  const fund = book.items.find((s: { symbol: string }) => s.symbol === "FXAIX");
  expect(vti.history).toBe("partial");
  expect(vti.realized).toBe(50);
  expect(fund).toMatchObject({ history: "partial", cost_basis_source: "broker", cost_basis: 250 });
  expect(fund.history_note).toMatch(/cost basis from broker/i);
  const lots = (await call("GET", "/investments/securities/VTI/lots")).body;
  expect(lots.items.map((t: { side: string }) => t.side).sort()).toEqual(["buy", "sell"]);
  expect(lots.items.every((t: { trade_key: string }) => t.trade_key === "t1" || t.trade_key === "t2")).toBe(true);
  const fxaixLots = (await call("GET", "/investments/securities/FXAIX/lots")).body;
  expect(fxaixLots.items).toEqual([]);
});

test("2026 performance defaults to SPY and treats a holding with no trades as a starting buy", async () => {
  const perf = (await call("GET", "/investments/performance")).body;
  expect(perf.period).toBe("2026");
  expect(perf.benchmark).toBe("SPY");
  expect(perf.from).toBe("2026-01-01");
  const fund = perf.positions.find((s: { symbol: string }) => s.symbol === "FXAIX");
  expect(fund.history).toBe("partial");
  expect(fund.history_note).toMatch(/treated as a buy/i);
  expect(perf.portfolio.sentence).toMatch(/SPY/);
  expect(perf.portfolio.return == null || Math.abs(perf.portfolio.return) < 1.5).toBe(true);
  if (perf.portfolio.return != null) expect(perf.portfolio.months.map((m: { month: string }) => m.month)).toEqual(expect.arrayContaining(["2026-01", "2026-12"]));
  const replay = (await call("GET", "/investments/counterfactual?benchmark=SPY")).body;
  expect(replay.period).toBe("2026");
  expect(replay.benchmark).toBe("SPY");
  expect(replay.positions.some((s: { symbol: string }) => s.symbol === "FXAIX")).toBe(true);
  expect((await call("GET", "/counterfactual?benchmark=QQQ")).body.benchmark).toBe("QQQ");
  const detail = (await call("GET", "/investments/securities/FXAIX?period=2026&benchmark=SPY")).body;
  expect(detail.lots).toEqual([]);
  expect(detail.security.cost_basis_source).toBe("broker");
});

test("trade dollars use quantity times price and drop dust and non-USD quotes", async () => {
  const { tradeDollars, tradeSide } = await import("@/server/securities");
  const base = { trade_key: "x", trade_date: "2026-02-01", side: "buy", raw_type: null, asset: "MAX", asset_name: null, quantity: 1000, price: 0.02, notional_usd: 18_000_000, fee: null, fee_asset: null, account_id: "fid", account_name: "Brokerage", source: "test" };
  expect(tradeDollars(base)).toBe(20);
  expect(tradeDollars({ ...base, quantity: 0.0001, price: 1, notional_usd: 0.0001 })).toBeNull();
  expect(tradeDollars({ ...base, asset_name: "priced in BTC", notional_usd: null })).toBeNull();
  expect(tradeSide({ side: "A", raw_type: "Close Long", quantity: 2 })).toBe("sell");
  expect(tradeSide({ side: "B", raw_type: "Open Long", quantity: 2 })).toBe("buy");
});

test("counterfactual replay buys and sells the benchmark at the trade dates", async () => {
  const { replayIntoBenchmark } = await import("@/server/securities");
  const closes = [
    { date: "2026-01-02", close: 100 },
    { date: "2026-06-01", close: 110 },
    { date: "2026-12-01", close: 120 },
  ];
  const held = replayIntoBenchmark([{ date: "2026-01-02", amount: 1000, action: "buy", label: "Buy", invented: false }], closes, "2026-12-01");
  expect(held.value).toBe(1200);
  const sold = replayIntoBenchmark([
    { date: "2026-01-02", amount: 1000, action: "buy", label: "Buy", invented: false },
    { date: "2026-06-01", amount: 550, action: "sell", label: "Sell", invented: false },
  ], closes, "2026-12-01");
  expect(sold.cash).toBe(550);
  expect(sold.value).toBe(1150);
});

test("spam tokens stay out of the counterfactual and a held stock with no trades still replays", async () => {
  const { sanityProblems, exclusionReason } = await import("@/server/securities");
  expect(exclusionReason({ symbol: "MAX", value: 0, quantity: 1_400_000, price: 0, close: 12, hasPrice: true, netWorth: 400_000 })).toMatch(/USD value/);
  expect(exclusionReason({ symbol: "COIN", value: 0, quantity: 10, price: 98, close: 98, hasPrice: true, netWorth: 400_000 })).toBeNull();
  const { priceSymbol } = await import("@/server/prices");
  expect(priceSymbol("WETH").symbol).toBe("ETH-USD");
  expect(priceSymbol("USOL").symbol).toBe("SOL-USD");
  await call("POST", "/accounts", { account_id: "wal", account_name: "Wallet", kind: "crypto", balance: 4385 });
  const saved = await call("POST", "/sync/batch", {
    source: "test",
    positions: [
      { snapshot_key: "max1", snapshot_date: "2026-12-20", account_id: "wal", asset: "MAX", asset_name: "spam", quantity: 1_400_000, price: 0, value_usd: 0 },
      { snapshot_key: "coin1", snapshot_date: "2026-12-20", account_id: "wal", asset: "COIN", asset_name: "Coinbase", quantity: 44.7, price: 98.1, value_usd: 4385, cost_basis_usd: 4000 },
    ],
  });
  expect(saved.status).toBe(200);
  const cf = (await call("GET", "/investments/counterfactual?benchmark=SPY")).body;
  const max = cf.positions.find((s: { symbol: string }) => s.symbol === "MAX");
  const coin = cf.positions.find((s: { symbol: string }) => s.symbol === "COIN");
  expect(max).toBeUndefined();
  expect(cf.portfolio.excluded.some((row: { symbol: string }) => row.symbol === "MAX")).toBe(true);
  expect(coin.counterfactual_worth).toBeGreaterThan(0);
  expect(cf.portfolio.counterfactual_worth).toBeLessThanOrEqual(cf.portfolio.actual_worth * 3);
  const perf = (await call("GET", "/investments/performance?period=2026")).body;
  expect(sanityProblems({ actual: perf.portfolio.actual_worth, counterfactual: perf.portfolio.counterfactual_worth, months: perf.portfolio.months })).toEqual([]);
  expect(perf.contributors.some((row: { symbol: string }) => row.symbol === "MAX")).toBe(false);
  expect(perf.detractors.some((row: { symbol: string }) => row.symbol === "MAX")).toBe(false);
});

test("a fully sold equity stays in the counterfactual from its buy and sell", async () => {
  const { exclusionReason } = await import("@/server/securities");
  expect(exclusionReason({ symbol: "TQQQ", value: 0, quantity: 0, price: 0, close: 54, hasPrice: true, netWorth: 400_000, tradeUsd: 2500 })).toBeNull();
  expect(exclusionReason({ symbol: "UETH", value: 0, quantity: 2, price: 0, close: 1570, hasPrice: true, netWorth: 400_000, mapped: true })).toBeNull();
  expect(exclusionReason({ symbol: "MAX", value: 0, quantity: 1_400_000, price: 0, close: 12, hasPrice: true, netWorth: 400_000 })).toMatch(/USD value/);
  await call("POST", "/accounts", { account_id: "sold", account_name: "Sold book", kind: "investment", balance: 100 });
  const saved = await call("POST", "/sync/batch", {
    source: "test",
    trades: [
      { trade_key: "coin-buy", account_id: "sold", trade_date: "2026-03-02", asset: "TQQQ", side: "buy", quantity: 10, price: 50, notional_usd: 500 },
      { trade_key: "coin-sell", account_id: "sold", trade_date: "2026-08-03", asset: "TQQQ", side: "sell", quantity: 10, price: 40, notional_usd: 400 },
    ],
  });
  expect(saved.status).toBe(200);
  const cf = (await call("GET", "/investments/counterfactual?benchmark=SPY")).body;
  const tqqq = cf.positions.find((s: { symbol: string }) => s.symbol === "TQQQ");
  expect(cf.portfolio.excluded.some((row: { symbol: string }) => row.symbol === "TQQQ")).toBe(false);
  expect(tqqq).toBeTruthy();
  expect(tqqq.actual_worth).toBe(400);
  expect(tqqq.counterfactual_worth).toBeGreaterThan(0);
  const perf = (await call("GET", "/investments/performance?period=2026")).body;
  const row = perf.positions.find((s: { symbol: string }) => s.symbol === "TQQQ");
  expect(row.gain).toBe(-100);
});

test("transaction spending leaves transfers out", async () => {
  await call("POST", "/accounts", { account_id: "chk2", account_name: "Checking", kind: "cash", balance: 100 });
  const today = (await call("GET", "/settings")).body.today;
  await call("POST", "/transactions", { account_id: "chk2", txn_date: today, merchant: "Cafe", amount: -20, category_id: "coffee" });
  await call("POST", "/transactions", { account_id: "chk2", txn_date: today, merchant: "Move", amount: -50, category_id: "transfer" });
  const all = (await call("GET", "/transactions?account_id=chk2")).body;
  expect(all.money_out).toBe(70);
  expect(all.spending_out).toBe(20);
  const spending = (await call("GET", "/transactions?account_id=chk2&kind=expense")).body;
  expect(spending.total).toBe(1);
  expect(spending.items[0].category_kind).toBe("expense");
});
