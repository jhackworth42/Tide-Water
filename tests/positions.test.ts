import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { priceSymbol } from "@/server/prices";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/clear-sample", {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.KRAKEN_API_KEY;
  delete process.env.KRAKEN_API_SECRET;
});

test("Zcash is quoted as ZEC-USD", () => {
  expect(priceSymbol("ZEC").symbol).toBe("ZEC-USD");
  expect(priceSymbol("ZEC", true).symbol).toBe("ZEC-USD");
});

test("Coinbase crypto holdings keep the unofficial ticker, price and cost basis", async () => {
  const pushed = await call("POST", "/sync/batch", {
    source: "plaid",
    accounts: [{
      account_id: "cb-1", institution_id: "ins_101967", name: "Coinbase Crypto", type: "investment", subtype: "crypto exchange",
    }],
    positions: [{
      account_id: "cb-1", institution_id: "ins_101967", snapshot_date: "2026-12-28",
      unofficial_currency_code: "ZEC", security_type: "cryptocurrency", quantity: 2,
      institution_price: 50, institution_value: 100, cost_basis: 80,
    }],
    trades: [{
      account_id: "cb-1", institution_id: "ins_101967", investment_transaction_id: "cb-fill-1",
      date: "2026-12-20", transaction_datetime: "2026-12-20T15:04:05Z",
      unofficial_currency_code: "ZEC", security_type: "cryptocurrency", type: "buy",
      quantity: 2, price: 40, amount: 80, fees: 1,
    }],
  });
  expect(pushed.status).toBe(200);
  const account = (await call("GET", "/accounts/cb-1")).body;
  expect(account).toMatchObject({ institution: "Coinbase", kind: "crypto" });
  const holdings = (await call("GET", "/holdings?account_id=cb-1")).body.items;
  expect(holdings).toMatchObject([{ asset: "ZEC", quantity: 2, price: 50, value: 100, cost_basis: 80, asset_class: "Crypto" }]);
  const trades = (await call("GET", "/trades?account_id=cb-1")).body.items;
  expect(trades).toMatchObject([{ asset: "ZEC", side: "buy", quantity: 2, price: 40, trade_ts_utc: "2026-12-20 15:04:05" }]);
  const portfolio = (await call("GET", "/investments?account_id=cb-1")).body;
  expect(portfolio.holdings.some((h: { asset: string }) => h.asset === "ZEC")).toBe(true);
});

test("Hyperliquid keeps the priced holdings and drops the zero-dollar copy and MAX", async () => {
  await call("POST", "/sync/batch", {
    source: "wallet",
    accounts: [{ account_id: "hl-wallet", institution: "Hyperliquid", account_name: "Hyperliquid — Hyperliquid 0x1111…2222", account_type: "crypto" }],
    positions: [
      { snapshot_date: "2026-12-28", account_id: "hl-wallet", institution: "Hyperliquid", account_name: "Hyperliquid — Hyperliquid 0x1111…2222", asset: "HYPE", quantity: 144.96, price: 20, value_usd: 2899.2 },
      { snapshot_date: "2026-12-28", account_id: "hl-wallet", institution: "Hyperliquid", account_name: "Hyperliquid — Hyperliquid 0x1111…2222", asset: "USDC", quantity: 10, price: 1, value_usd: 10 },
    ],
  });
  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hl-copy", institution: "Hyperliquid", account_name: "Hyperliquid 0x1111…2222", account_type: "crypto" }],
    positions: [
      { snapshot_date: "2026-12-28", account_id: "hl-copy", institution: "Hyperliquid", account_name: "Hyperliquid 0x1111…2222", asset: "HYPE", quantity: 144.96, price: 0, value_usd: 0 },
      { snapshot_date: "2026-12-28", account_id: "hl-copy", institution: "Hyperliquid", account_name: "Hyperliquid 0x1111…2222", asset: "USDC", quantity: 10, price: 0, value_usd: 0 },
      { snapshot_date: "2026-12-28", account_id: "hl-copy", institution: "Hyperliquid", account_name: "Hyperliquid 0x1111…2222", asset: "MAX", quantity: 1000, price: 0, value_usd: 0 },
    ],
  });
  const holdings = (await call("GET", "/holdings")).body.items as { account_id: string; asset: string; value: number }[];
  const mine = holdings.filter((h) => h.account_id === "hl-wallet" || h.account_id === "hl-copy");
  expect(mine.map((h) => h.asset).sort()).toEqual(["HYPE", "USDC"]);
  expect(mine.every((h) => h.account_id === "hl-copy" && h.value > 0)).toBe(true);
  const portfolio = (await call("GET", "/investments")).body;
  expect(portfolio.accounts.some((a: { account_id: string }) => a.account_id === "hl-wallet")).toBe(false);
  expect(portfolio.holdings.filter((h: { asset: string; account_name: string }) => h.asset === "HYPE" && /0x1111/.test(h.account_name))).toHaveLength(1);
  expect(portfolio.holdings.some((h: { asset: string }) => h.asset === "MAX")).toBe(false);
});

test("one Hyperliquid address keeps the canonical source, with UBTC named BTC and one HYPE price", async () => {
  await call("POST", "/sync/batch", {
    source: "wallet",
    accounts: [{ account_id: "wallet_hl", institution: "Hyperliquid", account_name: "Hyperliquid — 0x6f65abcd099d", account_type: "crypto", balance: 12000 }],
    positions: [
      { snapshot_date: "2026-12-29", account_id: "wallet_hl", institution: "Hyperliquid", account_name: "Hyperliquid — 0x6f65abcd099d", asset: "HYPE", quantity: 144.962, price: 68.93, value_usd: 9992.31 },
      { snapshot_date: "2026-12-29", account_id: "wallet_hl", institution: "Hyperliquid", account_name: "Hyperliquid — 0x6f65abcd099d", asset: "UBTC", quantity: 0.01916, price: 49060, value_usd: 939.99 },
      { snapshot_date: "2026-12-29", account_id: "wallet_hl", institution: "Hyperliquid", account_name: "Hyperliquid — 0x6f65abcd099d", asset: "USDC", quantity: 4.09, price: 1, value_usd: 4.09 },
    ],
  });
  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", account_type: "crypto", balance: 11000 }],
    positions: [
      { snapshot_date: "2026-12-29", account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", asset: "HYPE", quantity: 144.962, price: 64.53, value_usd: 9353.97 },
      { snapshot_date: "2026-12-29", account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", asset: "BTC", quantity: 0.01916, price: 48003, value_usd: 919.74 },
      { snapshot_date: "2026-12-29", account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", asset: "USDC", quantity: 4.09, price: 1, value_usd: 4.09 },
      { snapshot_date: "2026-12-29", account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", asset: "USDH", quantity: 1, price: 1, value_usd: 1 },
    ],
  });
  const portfolio = (await call("GET", "/investments")).body;
  const rows = portfolio.holdings.filter((h: { account_id: string }) => h.account_id === "wallet_hl" || h.account_id === "hyperliquid:0x6f65abcd099d");
  expect(rows.filter((h: { asset: string }) => h.asset === "HYPE")).toHaveLength(1);
  expect(portfolio.holdings.filter((h: { asset: string; account_name: string | null }) => h.asset === "HYPE" && /0x6f65/.test(h.account_name ?? ""))).toHaveLength(1);
  expect(rows.every((h: { account_id: string }) => h.account_id === "hyperliquid:0x6f65abcd099d")).toBe(true);
  expect(rows.some((h: { asset: string }) => h.asset === "UBTC")).toBe(false);
  expect(rows.find((h: { asset: string }) => h.asset === "BTC")).toMatchObject({ quantity: 0.01916 });
  const hype = rows.find((h: { asset: string }) => h.asset === "HYPE");
  expect(hype.price).toBeGreaterThan(1);
  expect(hype.price).not.toBe(68.93);
  expect(rows.find((h: { asset: string }) => h.asset === "USDC")).toMatchObject({ price: 1 });
  expect(rows.find((h: { asset: string }) => h.asset === "USDH")).toMatchObject({ price: 1 });
  expect(portfolio.accounts.some((a: { account_id: string }) => a.account_id === "wallet_hl")).toBe(false);
});

test("an EVM wallet on the Hyperliquid address keeps its on-chain holdings", async () => {
  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", account_type: "crypto", balance: 11000 }],
    positions: [
      { snapshot_date: "2026-12-29", account_id: "hyperliquid:0x6f65abcd099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x6f65…099d", asset: "HYPE", quantity: 144.962, price: 64.53, value_usd: 9353.97 },
    ],
  });
  await call("POST", "/sync/batch", {
    source: "wallet",
    accounts: [{ account_id: "evm_6f65", institution: "EVM wallet", account_name: "Wallet — EVM 0x6f65…099d", account_type: "crypto", balance: 13595.64 }],
    positions: [
      { snapshot_date: "2026-12-29", account_id: "evm_6f65", institution: "EVM wallet", account_name: "Wallet — EVM 0x6f65…099d", asset: "ETH", quantity: 2, price: 3000, value_usd: 6000 },
      { snapshot_date: "2026-12-29", account_id: "evm_6f65", institution: "EVM wallet", account_name: "Wallet — EVM 0x6f65…099d", asset: "USDC", quantity: 4000, price: 1, value_usd: 4000 },
      { snapshot_date: "2026-12-29", account_id: "evm_6f65", institution: "EVM wallet", account_name: "Wallet — EVM 0x6f65…099d", asset: "HYPE", quantity: 50, price: 71.9128, value_usd: 3595.64 },
    ],
  });
  const portfolio = (await call("GET", "/investments")).body;
  const evm = portfolio.holdings.filter((h: { account_id: string }) => h.account_id === "evm_6f65");
  expect(evm.map((h: { asset: string }) => h.asset).sort()).toEqual(["ETH", "HYPE", "USDC"]);
  expect(evm.reduce((sum: number, h: { value: number }) => sum + h.value, 0)).toBeCloseTo(13595.64, 2);
  expect(portfolio.accounts.some((a: { account_id: string; name?: string }) => a.account_id === "evm_6f65")).toBe(true);
  expect(portfolio.holdings.filter((h: { asset: string; account_id: string }) => h.asset === "HYPE" && h.account_id === "hyperliquid:0x6f65abcd099d")).toHaveLength(1);
  expect(portfolio.accounts.some((a: { account_id: string }) => a.account_id === "wallet_hl")).toBe(false);
});

test("an unpriced Hyperliquid set is valued at the spot price and stablecoins at $1", async () => {
  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hl-bare", institution: "Hyperliquid", account_name: "Hyperliquid 0xabcd…1234", account_type: "crypto", balance: 920.59 }],
    positions: [
      { snapshot_date: "2026-12-29", account_id: "hl-bare", institution: "Hyperliquid", account_name: "Hyperliquid 0xabcd…1234", asset: "HYPE", quantity: 144.96, price: 0, value_usd: 0, cost_basis_usd: 4979.64 },
      { snapshot_date: "2026-12-29", account_id: "hl-bare", institution: "Hyperliquid", account_name: "Hyperliquid 0xabcd…1234", asset: "USDC", quantity: 4.09, price: 0, value_usd: 0 },
      { snapshot_date: "2026-12-29", account_id: "hl-bare", institution: "Hyperliquid", account_name: "Hyperliquid 0xabcd…1234", asset: "USDH", quantity: 2, price: 0, value_usd: 0 },
    ],
  });
  const holdings = (await call("GET", "/holdings?account_id=hl-bare")).body.items as { asset: string; price: number; value: number; cost_basis: number | null }[];
  const hype = holdings.find((h) => h.asset === "HYPE");
  const usdc = holdings.find((h) => h.asset === "USDC");
  const usdh = holdings.find((h) => h.asset === "USDH");
  expect(hype?.price).toBeGreaterThan(1);
  expect(hype?.value).toBeGreaterThan(1000);
  expect(hype?.cost_basis).toBe(4979.64);
  expect(usdc).toMatchObject({ price: 1, value: 4.09 });
  expect(usdh).toMatchObject({ price: 1, value: 2 });
});

test("net worth counts one Hyperliquid balance per date and keeps the EVM wallet", async () => {
  const before = (await call("GET", "/net-worth?range=1M")).body as { as_of: string; net_worth: number; points: { date: string; net: number }[] };
  const prior = before.points.find((point) => point.date === "2026-12-28")?.net ?? before.net_worth;
  await call("POST", "/sync/batch", {
    source: "wallet",
    accounts: [
      { account_id: "wallet_hl_net", institution: "Hyperliquid", account_name: "Hyperliquid — 0x9999abcd0000000000000000000000000000099d", account_type: "crypto", balance: 10936.77, balance_date: "2026-12-28" },
      { account_id: "wallet_evm_net", institution: "EVM wallet", account_name: "Wallet — EVM 0x9999…099d", account_type: "crypto", balance: 13595.64, balance_date: "2026-12-28" },
    ],
    balances: [
      { account_id: "wallet_hl_net", balance_date: "2026-12-28", balance: 10936.77 },
      { account_id: "wallet_evm_net", balance_date: "2026-12-28", balance: 13595.64 },
    ],
  });
  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hyperliquid:0x9999abcd0000000000000000000000000000099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x9999…099d", account_type: "crypto", balance: 0, balance_date: before.as_of }],
    balances: [{ account_id: "hyperliquid:0x9999abcd0000000000000000000000000000099d", balance_date: before.as_of, balance: 0 }],
  });
  const during = (await call("GET", "/net-worth?range=1M")).body as { net_worth: number; points: { date: string; net: number }[] };
  expect(during.net_worth).toBeCloseTo(before.net_worth + 10936.77 + 13595.64, 2);
  expect(during.points.find((point) => point.date === "2026-12-28")?.net).toBeCloseTo(prior + 10936.77 + 13595.64, 2);

  await call("POST", "/sync/batch", {
    source: "hyperliquid",
    accounts: [{ account_id: "hyperliquid:0x9999abcd0000000000000000000000000000099d", institution: "Hyperliquid", account_name: "Hyperliquid 0x9999…099d", account_type: "crypto" }],
    balances: [{ account_id: "hyperliquid:0x9999abcd0000000000000000000000000000099d", balance_date: before.as_of, balance: 10297.95 }],
  });
  const after = (await call("GET", "/net-worth?range=1M")).body as { net_worth: number; points: { date: string; net: number }[] };
  expect(after.net_worth).toBeCloseTo(before.net_worth + 10297.95 + 13595.64, 2);
  expect(after.points.find((point) => point.date === "2026-12-28")?.net).toBeCloseTo(prior + 10936.77 + 13595.64, 2);
  const accounts = (await call("GET", "/accounts?include_inactive=true")).body.items as { account_id: string; include_in_net_worth: boolean; balance: number }[];
  expect(accounts.find((account) => account.account_id === "wallet_hl_net")).toMatchObject({ include_in_net_worth: false, balance: 10936.77 });
  expect(accounts.find((account) => account.account_id === "hyperliquid:0x9999abcd0000000000000000000000000000099d")).toMatchObject({ include_in_net_worth: true, balance: 10297.95 });
  expect(accounts.find((account) => account.account_id === "wallet_evm_net")).toMatchObject({ include_in_net_worth: true, balance: 13595.64 });
});

test("Kraken stays idle without keys and records balances and trades when the key is set", async () => {
  const idle = await call("POST", "/exchanges/sync", {});
  expect(idle.status).toBe(200);
  expect(idle.body.kraken).toMatchObject({ status: "idle" });
  expect(idle.body.coinbase).toMatchObject({ status: "idle" });

  process.env.KRAKEN_API_KEY = "public-key";
  process.env.KRAKEN_API_SECRET = Buffer.from("kraken-secret").toString("base64");
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (path.includes("/0/private/Balance")) {
      return Response.json({ error: [], result: { ZEC: "1.5", USD: "0" } });
    }
    if (path.includes("/0/private/TradesHistory")) {
      return Response.json({ error: [], result: { trades: { "T-1": { ordertxid: "O-1", pair: "ZECUSD", time: 1767225600.25, type: "buy", price: "40", cost: "60", fee: "0.1", vol: "1.5" } } } });
    }
    if (path.includes("/0/private/Ledgers")) {
      return Response.json({ error: [], result: { ledger: {
        "L-trade": { refid: "T-1", time: 1767225600.25, type: "trade", asset: "ZEC", amount: "1.5", fee: "0" },
        "L-dep": { refid: "D-1", time: 1767139200, type: "deposit", asset: "ZEC", amount: "1.5", fee: "0" },
      } } });
    }
    if (path.includes("finance.yahoo.com")) {
      return Response.json({ chart: { result: [{ timestamp: [1767225600], indicators: { quote: [{ close: [42] }] } }] } });
    }
    throw new Error(`unexpected ${path} ${init?.body ?? ""}`);
  });

  const synced = await call("POST", "/exchanges/sync", {});
  expect(synced.body.kraken.status).toBe("ok");
  const holdings = (await call("GET", "/holdings?account_id=kraken")).body.items;
  expect(holdings).toMatchObject([{ asset: "ZEC", quantity: 1.5, price: 42 }]);
  const trades = (await call("GET", "/trades?account_id=kraken&limit=20")).body.items as { raw_type: string; trade_ts_utc: string; asset: string }[];
  expect(trades.some((t) => t.raw_type === "buy" && t.trade_ts_utc.startsWith("2026-01-01 00:00:00"))).toBe(true);
  expect(trades.filter((t) => t.asset === "ZEC" && t.raw_type === "trade")).toHaveLength(0);
  expect(trades.some((t) => t.raw_type === "deposit")).toBe(true);
});
