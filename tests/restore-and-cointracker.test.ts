import { expect, test } from "vitest";
import { openCointrackerLots, parseCointracker, scaleLotsToSnapshot } from "@/server/cointracker";
import { sql } from "@/server/db";
import { dropsKnownBalance } from "@/server/wallets";
import { call, TOKEN } from "./helpers";
import { handleApi } from "@/server/api/handle";

const header = "Date,Type,Transaction ID,Received Quantity,Received Currency,Received Cost Basis (USD),Received Wallet,Received Address,Received Comment,Sent Quantity,Sent Currency,Sent Cost Basis (USD),Sent Wallet,Sent Address,Sent Comment,Fee Amount,Fee Currency,Fee Cost Basis (USD),Realized Return (USD),Fee Realized Return (USD),Transaction Hash,Block Explorer URL";

function csv(rows: string[]) {
  return [header, ...rows].join("\n");
}

test("a shared address does not retire the Hyperliquid account or the EVM wallet", async () => {
  await call("POST", "/data/clear-sample", {});
  const address = "0x6f6500000000000000000000000000000000099d";
  await call("POST", "/accounts", { account_id: "hyperliquid:0x6f65", account_name: "Hyperliquid 0x6f65…099d", kind: "crypto", balance: 10347, source: "hyperliquid" });
  await sql("update accounts set source = 'hyperliquid', active = true where account_id = 'hyperliquid:0x6f65'");
  await call("POST", "/accounts", { account_id: "wallet-evm-6f65", account_name: "Wallet — EVM 0x6f65…099d", kind: "crypto", balance: 13147 });
  await sql("update accounts set source = 'wallet', active = true where account_id = 'wallet-evm-6f65'");
  await call("POST", "/accounts", { account_id: "wallet_d0412f357b788c2d", account_name: "Hyperliquid — Hyperliquid 0x6f65…099d", kind: "crypto", balance: 10347 });
  await call("PATCH", "/accounts/wallet_d0412f357b788c2d", { include_in_net_worth: false });
  await sql("update accounts set active = false where account_id in ('hyperliquid:0x6f65', 'wallet-evm-6f65')");
  await sql("insert into wallets (id, address, kind, enabled) values ('wallet-evm-6f65', $1, 'evm', true) on conflict do nothing", [address]);

  const accounts = (await call("GET", "/accounts")).body.items as { account_id: string; include_in_net_worth: boolean }[];
  const ids = accounts.map((account) => account.account_id);
  expect(ids).toContain("hyperliquid:0x6f65");
  expect(ids).toContain("wallet-evm-6f65");
  expect(accounts.find((account) => account.account_id === "wallet_d0412f357b788c2d")?.include_in_net_worth).toBe(false);

  const investments = (await call("GET", "/investments")).body;
  const names = JSON.stringify(investments);
  expect(names).toContain("Hyperliquid 0x6f65");
  expect(names).toContain("EVM 0x6f65");
});

test("a sync that would wipe yesterday's balance is treated as a drop", () => {
  expect(dropsKnownBalance(10347, 0)).toBe(true);
  expect(dropsKnownBalance(10347, 10000)).toBe(false);
  expect(dropsKnownBalance(20, 0)).toBe(false);
});

test("Coinbase stays one balance-only crypto line, including ZEC, until coins are imported", async () => {
  await call("POST", "/accounts", { account_id: "coinbase-only", account_name: "Coinbase", institution: "Coinbase", kind: "crypto", balance: 50000 });
  const byAsset = (await call("GET", "/investments/by-asset")).body;
  const crypto = byAsset.classes.find((row: { key: string }) => row.key === "crypto");
  expect(crypto.assets.some((asset: { name: string }) => /coinbase/i.test(asset.name))).toBe(true);
  expect(crypto.assets.some((asset: { symbol: string }) => asset.symbol === "ZEC")).toBe(false);
});

test("CoinTracker lots use HIFO, carry transfers, and fall back when basis is unknown", () => {
  const rows = parseCointracker(csv([
    "01/02/2026 10:00:00,BUY,buy-1,1,BTC,100,Coinbase BTC Wallet,,,,100,USD,100,Coinbase USD Wallet,,,,,,,",
    "01/03/2026 10:00:00,BUY,buy-2,1,BTC,...,Coinbase BTC Wallet,,,40,USD,,Coinbase USD Wallet,,,,,,,",
    "01/04/2026 10:00:00,TRANSFER,xfer-1,1,BTC,100,Kraken BTC Wallet,,,1,BTC,100,Coinbase BTC Wallet,,,,,,,",
  ]));
  const lots = openCointrackerLots(rows);
  const coinbase = lots.filter((lot) => lot.wallet.startsWith("Coinbase") && lot.asset === "BTC");
  const kraken = lots.filter((lot) => lot.wallet.startsWith("Kraken") && lot.asset === "BTC");
  expect(coinbase).toHaveLength(1);
  expect(coinbase[0].cost).toBe(40);
  expect(kraken).toHaveLength(1);
  expect(kraken[0].cost).toBe(100);
});

test("CoinTracker import is idempotent and writes Coinbase holdings", async () => {
  await call("POST", "/accounts", { account_id: "03da0721-6ac6-471f-b6ba-68674ae18ad2", account_name: "Coinbase", institution: "Coinbase", kind: "crypto", balance: 1000 });
  const file = csv([
    "01/02/2026 10:00:00,BUY,buy-btc,0.01,BTC,500,Coinbase BTC Wallet,,,,500,USD,500,Coinbase USD Wallet,,,,,,,",
  ]);
  const upload = async () => {
    const form = new FormData();
    form.set("file", new File([file], "cointracker.csv", { type: "text/csv" }));
    const res = await handleApi(new Request("http://localhost/api/v1/import/cointracker", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: form,
    }));
    return { status: res.status, body: await res.json() };
  };
  const first = await upload();
  expect(first.status).toBe(200);
  const second = await upload();
  expect(second.status).toBe(200);
  const holdings = (await call("GET", "/holdings?account_id=03da0721-6ac6-471f-b6ba-68674ae18ad2")).body.items as { asset: string; quantity: number }[];
  expect(holdings.filter((row) => row.asset === "BTC")).toHaveLength(1);
  expect(holdings.find((row) => row.asset === "BTC")?.quantity).toBeCloseTo(0.01, 6);
  const [{ n }] = await sql<{ n: number }>("select count(*)::int as n from imported_lots where account_id = '03da0721-6ac6-471f-b6ba-68674ae18ad2' and source = 'cointracker'");
  expect(n).toBe(1);
});

test("a later partial CoinTracker export adds to the stored transactions", async () => {
  const upload = async (file: string) => {
    const form = new FormData();
    form.set("file", new File([file], "cointracker.csv", { type: "text/csv" }));
    const res = await handleApi(new Request("http://localhost/api/v1/import/cointracker", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: form,
    }));
    return res.status;
  };
  expect(await upload(csv([
    "01/02/2026 10:00:00,BUY,buy-btc,0.01,BTC,500,Coinbase BTC Wallet,,,,500,USD,500,Coinbase USD Wallet,,,,,,,",
  ]))).toBe(200);
  expect(await upload(csv([
    "02/02/2026 10:00:00,BUY,buy-eth,2,ETH,3400,Coinbase ETH Wallet,,,,3400,USD,3400,Coinbase USD Wallet,,,,,,,",
  ]))).toBe(200);
  const holdings = (await call("GET", "/holdings?account_id=03da0721-6ac6-471f-b6ba-68674ae18ad2")).body.items as { asset: string; quantity: number }[];
  expect(holdings.find((row) => row.asset === "BTC")?.quantity).toBeCloseTo(0.01, 6);
  expect(holdings.find((row) => row.asset === "ETH")?.quantity).toBeCloseTo(2, 6);
});

test("a holdings snapshot wins over a later CoinTracker import", async () => {
  const snap = await call("POST", "/import/holdings-snapshot", {
    account_id: "03da0721-6ac6-471f-b6ba-68674ae18ad2",
    as_of: "2026-12-30",
    source: "coinbase",
    positions: [{ asset: "ETH", quantity: 2, cost_basis: 3400 }],
  });
  expect(snap.status).toBe(200);
  const form = new FormData();
  form.set("file", new File([csv([
    "03/02/2026 10:00:00,BUY,buy-eth-2,5,ETH,1000,Coinbase ETH Wallet,,,,1000,USD,1000,Coinbase USD Wallet,,,,,,,",
  ])], "cointracker.csv", { type: "text/csv" }));
  const again = await handleApi(new Request("http://localhost/api/v1/import/cointracker", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
    body: form,
  }));
  expect(again.status).toBe(200);
  const holdings = (await call("GET", "/holdings?account_id=03da0721-6ac6-471f-b6ba-68674ae18ad2")).body.items as { asset: string; quantity: number; cost_basis: number }[];
  expect(holdings.find((row) => row.asset === "ETH")?.quantity).toBeCloseTo(2, 6);
  expect(holdings.find((row) => row.asset === "ETH")?.cost_basis).toBeCloseTo(3400, 2);
});

test("snapshot scaling keeps lot dates and adds a residual for the rest", () => {
  const scaled = scaleLotsToSnapshot([{ acquired: "2026-01-02", quantity: 1, cost: 100 }], 2, 250);
  expect(scaled[0]).toMatchObject({ acquired: "2026-01-02", quantity: 1 });
  expect(scaled[1]).toMatchObject({ quantity: 1, cost: 150, residual: true });
});
