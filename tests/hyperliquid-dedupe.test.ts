import { beforeAll, expect, test } from "vitest";
import { call } from "./helpers";

beforeAll(async () => {
  await call("POST", "/data/erase", { confirm: "erase everything" });
});

const fill = (over: Record<string, unknown>) => ({
  trade_date: "2025-05-27",
  trade_ts_utc: "2025-05-27 14:00:00",
  side: "buy",
  quantity: 0.01,
  price: 100000,
  notional_usd: 1000,
  order_id: "oid-1",
  tx_hash: "0xabc",
  is_cash_sweep: false,
  ...over,
});

test("a wallet copy of a Hyperliquid fill is excluded once, and identical partial fills stay", async () => {
  const canonical = [
    fill({ trade_key: "hl-1", asset: "BTC", asset_class: "crypto_spot" }),
    fill({ trade_key: "hl-2", asset: "BTC", asset_class: "crypto_spot" }),
    fill({ trade_key: "hl-hype", trade_date: "2026-03-02", trade_ts_utc: "2026-03-02 16:00:01", asset: "HYPE", asset_class: "crypto_perp", side: "sell", quantity: 10, price: 20, notional_usd: 200, order_id: "oid-h" }),
  ];
  const wallet = [
    fill({ trade_key: "w-1", trade_ts_utc: "2025-05-27 14:00:01", asset: "UBTC", asset_class: "Crypto" }),
    fill({ trade_key: "w-2", asset: "UBTC", asset_class: "Crypto" }),
    fill({ trade_key: "w-hype", trade_date: "2026-03-02", trade_ts_utc: "2026-03-02 16:00:00", asset: "HYPE-PERP", asset_class: "Perps", side: "sell", quantity: 10, price: 20, notional_usd: 200, order_id: "oid-h" }),
    fill({ trade_key: "w-extra", asset: "USOL", asset_class: "Crypto", order_id: "oid-sol", quantity: 2, price: 150, notional_usd: 300 }),
  ];
  await call("POST", "/sync/trades", { source: "wallet", rows: wallet.map((row) => ({ ...row, account_id: "wallet_hl", account_name: "Wallet" })) });
  await call("POST", "/sync/trades", { source: "hyperliquid", rows: canonical.map((row) => ({ ...row, account_id: "hyperliquid:0xabc", account_name: "Hyperliquid" })) });

  const all = (await call("GET", "/trades?limit=50")).body;
  expect(all.total).toBe(4);
  expect(all.items.filter((t: { source: string }) => t.source === "hyperliquid")).toHaveLength(3);
  expect(all.items.filter((t: { asset: string }) => t.asset === "BTC")).toHaveLength(2);
  expect(all.items.some((t: { trade_key: string }) => t.trade_key === "w-1" || t.trade_key === "w-2" || t.trade_key === "w-hype")).toBe(false);
  expect(all.items.some((t: { trade_key: string; asset: string }) => t.trade_key === "w-extra" && t.asset === "USOL")).toBe(true);

  const hype = (await call("GET", "/investments/securities/HYPE/lots")).body;
  expect(hype.items).toHaveLength(1);
  expect(hype.items[0]).toMatchObject({ source: "hyperliquid", asset: "HYPE", amount: 200 });

  const year = (await call("GET", "/trades?from=2026-01-01&to=2026-12-31")).body;
  expect(year.sold).toBe(200);
  expect(year.bought).toBe(0);
});

test("identical fills inside one source are not collapsed", async () => {
  await call("POST", "/data/erase", { confirm: "erase everything" });
  const rows = [
    fill({ trade_key: "same-1", asset: "BTC" }),
    fill({ trade_key: "same-2", asset: "BTC" }),
    fill({ trade_key: "same-3", asset: "BTC" }),
  ];
  await call("POST", "/sync/trades", { source: "hyperliquid", rows: rows.map((row) => ({ ...row, account_id: "hyperliquid:0xabc" })) });
  const listed = (await call("GET", "/trades?asset=BTC")).body;
  expect(listed.total).toBe(3);
  expect(listed.bought).toBe(3000);
});
