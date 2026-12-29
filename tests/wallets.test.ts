import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addressProblem, guessKind, looksSecret, normalizeAddress } from "@/lib/wallets";
import { decodeBalances, encodeBalances } from "@/server/chain/evm";
import { clearHyperliquid } from "@/server/chain/hyperliquid";
import { clearPrices } from "@/server/chain/prices";
import { call, rpc } from "./helpers";

// Made-up addresses: repeated patterns nobody holds a key for.
const EVM = `0x${"Ab".repeat(20)}`;
const EVM2 = `0x${"12".repeat(20)}`;
const SOL = "11111111111111111111111111111112";
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

type Reply = unknown | (() => Response);
type World = { hosts: Record<string, Reply>; hl: Record<string, Reply>; evm: Record<string, bigint[]>; prices: Record<string, number>; asked: string[] };
let world: World;

const word = (n: number | bigint) => n.toString(16).padStart(64, "0");
/** What Multicall3 returns for these balances, with zeros for the tokens after them. */
function multicall(data: string, balances: bigint[]) {
  const count = Number(BigInt(`0x${data.slice(10 + 64, 10 + 128)}`));
  const items = Array.from({ length: count }, (_, i) => word(1) + word(64) + word(32) + word(balances[i] ?? BigInt(0)));
  return `0x${word(32)}${word(count)}${items.map((_, i) => word(count * 32 + i * 128)).join("")}${items.join("")}`;
}
const CHAIN_OF: Record<string, string> = {
  "ethereum-rpc.publicnode.com": "ethereum", "eth.drpc.org": "ethereum", "arb1.arbitrum.io": "arbitrum", "mainnet.base.org": "base",
  "mainnet.optimism.io": "optimism", "polygon-bor-rpc.publicnode.com": "polygon", "rpc.hyperliquid.xyz": "hyperevm", "eth-mainnet.g.alchemy.com": "ethereum",
};
const status = (code: number) => () => new Response("no", { status: code });
const answer = (r: Reply) => (typeof r === "function" ? (r as () => Response)() : Response.json(r));

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  world.asked.push(url.hostname);
  if (url.hostname in world.hosts) return answer(world.hosts[url.hostname]);
  if (url.hostname === "coins.llama.fi") {
    const ids = decodeURIComponent(url.pathname.split("/").pop()!).split(",").map((x) => x.replace("coingecko:", ""));
    return Response.json({ coins: Object.fromEntries(ids.flatMap((id) => (id in world.prices ? [[`coingecko:${id}`, { price: world.prices[id] }]] : []))) });
  }
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  if (url.hostname === "api.hyperliquid.xyz") {
    const key = body.dex ? `${body.type}:${body.dex}` : body.type;
    return key in world.hl ? answer(world.hl[key]) : status(500)();
  }
  const chain = CHAIN_OF[url.hostname];
  if (chain) {
    expect(body.params[0].to.toLowerCase()).toBe(MULTICALL);
    return Response.json({ jsonrpc: "2.0", id: 1, result: multicall(body.params[0].data, world.evm[chain] ?? []) });
  }
  return status(503)();
}

const perps = (accountValue: string, positions: object[] = []) => ({ marginSummary: { accountValue }, assetPositions: positions.map((position) => ({ type: "oneWay", position })) });
const HL = {
  userAbstraction: "default",
  spotClearinghouseState: { balances: [
    { coin: "USDC", token: 0, total: "100.0", hold: "0", entryNtl: "0.0" },
    { coin: "HYPE", token: 150, total: "10.0", hold: "0", entryNtl: "300.0" },
    { coin: "SPAM", token: 9, total: "5000000", hold: "0", entryNtl: "0.0" },
    { coin: "THIN", token: 8, total: "5000000", hold: "0", entryNtl: "0.0" },
  ] },
  borrowLendUserState: { tokenToState: [[0, { borrow: { value: "0.0" }, supply: { value: "40.0" } }]] },
  // Contexts come in another order and number than the markets, as they do live.
  spotMetaAndAssetCtxs: [
    { universe: [{ name: "@107", tokens: [150, 0] }, { name: "@8", tokens: [8, 0] }],
      tokens: [{ name: "USDC", index: 0 }, { name: "THIN", index: 8 }, { name: "SPAM", index: 9 }, { name: "HYPE", index: 150 }] },
    [{ coin: "@8", midPx: "3.0", dayNtlVlm: "12" }, { coin: "@55", midPx: "999", dayNtlVlm: "1e9" }, { coin: "@107", midPx: "50.0", dayNtlVlm: "9000000" }],
  ],
  perpDexs: [null, { name: "xyz" }],
  clearinghouseState: perps("1000.0", [
    { coin: "BTC", szi: "0.1", unrealizedPnl: "200.0", positionValue: "9000.0", leverage: { type: "cross", value: 5 } },
    { coin: "ETH", szi: "-2", unrealizedPnl: "-50.0", positionValue: "6000.0", leverage: { type: "cross", value: 3 } },
  ]),
  "clearinghouseState:xyz": perps("0.0"),
  delegatorSummary: { delegated: "3.0", undelegated: "1.0", totalPendingWithdrawal: "1.0" },
  userVaultEquities: [{ vaultAddress: "0x1", equity: "25.5" }],
  userFills: [
    { coin: "BTC", px: "80000", sz: "0.1", side: "B", time: Date.UTC(2026, 11, 1, 23, 30), dir: "Open Long", hash: `0x${"0".repeat(64)}`, oid: 1, tid: 11, fee: "2.5", feeToken: "USDC" },
    { coin: "@107", px: "30", sz: "10", side: "B", time: Date.UTC(2026, 11, 2), dir: "Buy", hash: "0xfeed", oid: 2, tid: 12, fee: "0.01", feeToken: "HYPE" },
    { coin: "xyz:TSLA", px: "400", sz: "1", side: "A", time: Date.UTC(2026, 11, 3), dir: "Close Long", hash: "0xbeef", oid: 3, tid: 13, fee: "0.1", feeToken: "USDC" },
  ],
};

const add = async (body: object) => (await call("POST", "/wallets", body)).body;
const sync = async (id: string) => (await call("POST", `/wallets/${id}/sync`, {})).body;
type Row = Record<string, never>;
const holdings = async (id: string): Promise<Record<string, Row>> =>
  Object.fromEntries((await call("GET", `/holdings?account_id=${id}`)).body.items.map((h: { asset: string }) => [h.asset, h]));
const eth = (n: number) => BigInt(Math.round(n * 1e6)) * BigInt(1e12);

beforeEach(async () => {
  world = {
    hosts: {}, hl: structuredClone(HL), evm: {}, asked: [],
    prices: { ethereum: 2000, "usd-coin": 1, solana: 100, "jito-staked-sol": 120, "wrapped-steth": 2400, "polygon-ecosystem-token": 0.5 },
  };
  clearPrices();
  clearHyperliquid();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  await call("POST", "/data/erase", { confirm: "erase everything" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("addresses are checked strictly and secrets are never repeated back", async () => {
  expect(addressProblem("evm", EVM)).toBeNull();
  expect(addressProblem("hyperliquid", ` ${EVM} `)).toBeNull();
  expect(addressProblem("solana", SOL)).toBeNull();
  expect(addressProblem("solana", USDC_SOL)).toBeNull();
  for (const bad of ["", "0x", EVM.slice(0, 41), `${EVM}0`, EVM.slice(2), `0x${"zz".repeat(20)}`, "name.eth", SOL]) {
    expect(addressProblem("evm", bad), bad).not.toBeNull();
    expect(addressProblem("hyperliquid", bad), bad).not.toBeNull();
  }
  // Right letters and length, but not 32 bytes; then letters base58 leaves out.
  for (const bad of ["", "z".repeat(44), "2".repeat(32), "0".repeat(32), "l".repeat(40), SOL.slice(0, 31), EVM]) {
    expect(addressProblem("solana", bad), bad).not.toBeNull();
  }
  expect([guessKind(EVM), guessKind(SOL), guessKind("hello")]).toEqual(["evm", "solana", null]);
  expect(normalizeAddress("evm", ` ${EVM}`)).toBe(EVM.toLowerCase());
  expect(normalizeAddress("solana", USDC_SOL)).toBe(USDC_SOL);

  const key = `0x${"c3".repeat(32)}`;
  const phrase = "apple banana cherry dragon eagle forest garden harbor island jungle kitten lemon";
  for (const secret of [key, key.slice(2), phrase, "5".repeat(88), `[${Array(64).fill("17").join(",")}]`]) {
    expect(looksSecret(secret)).toBe(true);
    const res = await call("POST", "/wallets", { address: secret, kind: "evm" });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("private key or recovery phrase");
    expect(JSON.stringify(res.body)).not.toContain(secret.slice(4, 24));
  }
  expect(world.asked).toEqual([]);
});

test("wallets can be added once, listed, edited and removed", async () => {
  const w = await add({ address: EVM, kind: "evm", label: " Cold storage " });
  expect(w).toMatchObject({ label: "Cold storage", address: EVM.toLowerCase(), kind: "evm", enabled: true, last_synced_at: null, last_sync_status: null, last_sync_error: null, account_id: null, value: null });
  expect(w.chains).toEqual(["ethereum", "arbitrum", "base", "optimism", "polygon", "hyperevm"]);
  expect((await call("POST", "/wallets", { address: EVM.toLowerCase(), kind: "evm" })).status).toBe(409);
  // The same address on Hyperliquid is a separate balance.
  const h = await add({ address: EVM, kind: "hyperliquid" });
  expect(h).toMatchObject({ chains: [], label: null });
  expect((await call("GET", "/wallets")).body.items.map((x: { id: string }) => x.id)).toEqual([w.id, h.id]);

  const patch = (id: string, body: object) => call("PATCH", `/wallets/${id}`, body);
  expect((await patch(w.id, { chains: ["base", "ethereum", "base"], enabled: false })).body).toMatchObject({ chains: ["ethereum", "base"], enabled: false, label: "Cold storage" });
  expect((await patch(w.id, { chains: [] })).status).toBe(400);
  expect((await patch(w.id, { chains: ["dogechain"] })).status).toBe(400);
  expect((await patch(h.id, { chains: ["base"] })).status).toBe(400);
  expect((await patch("wallet_none", { label: "x" })).status).toBe(404);
  expect((await call("POST", "/wallets", { address: SOL, kind: "bitcoin" })).status).toBe(400);
  expect((await call("POST", "/wallets", { address: SOL, kind: "solana" }, { authorization: "Bearer nope" })).status).toBe(401);

  expect((await call("DELETE", `/wallets/${w.id}`)).body).toEqual({ deleted: w.id });
  expect((await call("GET", `/wallets/${w.id}`)).status).toBe(404);
  expect((await call("DELETE", `/wallets/${w.id}`)).status).toBe(404);
  expect((await call("POST", `/wallets/${w.id}/sync`, {})).status).toBe(404);
});

test("multicall data is encoded and decoded to the letter", () => {
  const token = { symbol: "X", address: `0x${"34".repeat(20)}`, decimals: 6 };
  const data = encodeBalances(EVM, [token]);
  const words = data.slice(10).match(/.{64}/g)!;
  expect(data.slice(0, 10)).toBe("0x82ad56cb");
  expect((data.length - 10) % 64).toBe(0);
  expect(words.slice(0, 4).map((x) => parseInt(x, 16))).toEqual([32, 2, 64, 256]);
  expect(words[4].slice(24)).toBe(MULTICALL.slice(2));
  expect(words.slice(5, 8).map((x) => parseInt(x, 16))).toEqual([1, 96, 36]);
  expect(words[8] + words[9]).toBe(`4d2301cc${"0".repeat(24)}${"ab".repeat(20)}`.padEnd(128, "0"));
  expect(words[10].slice(24)).toBe("34".repeat(20));
  expect(words[14].slice(0, 8)).toBe("70a08231");
  expect(decodeBalances(multicall(data, [BigInt(7), BigInt(9)]), 2)).toEqual([BigInt(7), BigInt(9)]);
  expect(() => decodeBalances("0x", 2)).toThrow();
  expect(() => decodeBalances(multicall(data, []).slice(0, -64), 2)).toThrow();
});

test("an EVM wallet adds up chains and reaches accounts, holdings, investments and net worth", async () => {
  world.evm = { ethereum: [eth(1.5), BigInt(250_000_000)], arbitrum: [eth(0.5)], polygon: [eth(10)] };
  const w = await add({ address: EVM, kind: "evm", label: "Main" });
  const r = await sync(w.id);
  expect(r).toMatchObject({ positions: 3, trades_added: 0, wallet: { last_sync_status: "ok", last_sync_error: null, value: 4255, account_id: w.id } });
  const h = await holdings(w.id);
  expect(h.ETH).toMatchObject({ quantity: 2, price: 2000, value: 4000, asset_class: "Crypto", asset_name: "Ether on Ethereum and Arbitrum" });
  expect(h.USDC).toMatchObject({ quantity: 250, value: 250 });
  expect(h.POL).toMatchObject({ quantity: 10, value: 5 });
  const account = (await call("GET", `/accounts/${w.id}`)).body;
  expect(account).toMatchObject({ account_name: "Wallet \u2014 Main", kind: "crypto", balance: 4255, source: "wallet", last4: "abab" });
  expect((await call("GET", "/net-worth")).body.net_worth).toBe(4255);
  expect((await call("GET", "/investments")).body).toMatchObject({ total_value: 4255 });
});

test("syncing again changes nothing, sold assets leave, and an emptied wallet reads zero", async () => {
  world.evm = { ethereum: [eth(1), BigInt(100_000_000)] };
  const w = await add({ address: EVM, kind: "evm" });
  await sync(w.id);
  const count = async () => (await call("GET", "/data")).body;
  const before = await count();
  await sync(w.id);
  expect(await count()).toEqual(before);

  world.evm.ethereum = [eth(2)];
  await sync(w.id);
  expect(Object.keys(await holdings(w.id))).toEqual(["ETH"]);
  world.evm.ethereum = [];
  expect((await sync(w.id)).wallet).toMatchObject({ value: 0, last_sync_status: "ok" });
  expect(Object.values(await holdings(w.id))).toMatchObject([{ asset: "ETH", quantity: 0, value: 0 }]);
  expect((await call("GET", "/net-worth")).body.net_worth).toBe(0);
});

test("a backup server steps in, and a chain that is down keeps its last balance", async () => {
  world.evm = { ethereum: [eth(1)], base: [eth(3)] };
  world.hosts["ethereum-rpc.publicnode.com"] = status(429);
  const w = await add({ address: EVM, kind: "evm", chains: ["ethereum", "base"] });
  expect((await sync(w.id)).wallet).toMatchObject({ last_sync_status: "ok", value: 8000 });
  expect(world.asked).toContain("eth.drpc.org");

  world.hosts["mainnet.base.org"] = () => { throw new TypeError("fetch failed"); };
  world.evm.ethereum = [eth(2)];
  world.prices.ethereum = 1000;
  clearPrices();
  const { wallet } = await sync(w.id);
  // 2 ETH now, plus the 3 last seen on Base, both at the new price.
  expect(wallet).toMatchObject({ last_sync_status: "partial", value: 5000 });
  expect(wallet.last_sync_error).toMatch(/^Base: base-rpc.publicnode.com answered with error 503\. Using balances from \d{4}-/);

  world.hosts["ethereum-rpc.publicnode.com"] = world.hosts["eth.drpc.org"] = status(500);
  const synced = wallet.last_synced_at;
  const failed = (await sync(w.id)).wallet;
  expect(failed).toMatchObject({ last_sync_status: "error", value: 5000, last_synced_at: synced });
  expect(failed.last_sync_error).toContain("Ethereum:");

  delete world.hosts["mainnet.base.org"];
  delete world.hosts["eth.drpc.org"];
  expect((await sync(w.id)).wallet).toMatchObject({ last_sync_status: "ok", last_sync_error: null });
});

test("prices fall back to CoinGecko, then to the last known price, then to none", async () => {
  world.evm = { ethereum: [eth(1), BigInt(5_000_000)] };
  world.hosts["coins.llama.fi"] = status(500);
  world.hosts["api.coingecko.com"] = { ethereum: { usd: 1900 } };
  const w = await add({ address: EVM, kind: "evm", chains: ["ethereum"] });
  const first = (await sync(w.id)).wallet;
  expect(first).toMatchObject({ value: 1900, last_sync_status: "partial", last_sync_error: "No price was found for USDC, so it counts as $0." });
  expect((await holdings(w.id)).USDC).toMatchObject({ quantity: 5, price: null, value: 0 });

  clearPrices();
  world.hosts["api.coingecko.com"] = status(429);
  world.evm.ethereum = [eth(2)];
  const second = (await sync(w.id)).wallet;
  expect(second).toMatchObject({ value: 3800, last_sync_status: "partial" });
  expect(second.last_sync_error).toBe("Live prices were not available for ETH, so the last known ones are used.");
});

test("optional keys are tried first and never reach an error message", async () => {
  vi.stubEnv("ALCHEMY_API_KEY", "alchemy-secret");
  vi.stubEnv("ETHERSCAN_API_KEY", "etherscan-secret");
  vi.stubEnv("HELIUS_API_KEY", "helius-secret");
  world.evm = { ethereum: [eth(1)] };
  const w = await add({ address: EVM, kind: "evm", chains: ["ethereum"] });
  expect((await sync(w.id)).wallet.value).toBe(2000);
  expect(world.asked[0]).toBe("eth-mainnet.g.alchemy.com");
  expect(world.asked).not.toContain("ethereum-rpc.publicnode.com");

  world.hosts = Object.fromEntries(["eth-mainnet.g.alchemy.com", "ethereum-rpc.publicnode.com", "eth.drpc.org", "api.etherscan.io"].map((h) => [h, status(403)]));
  const s = await add({ address: SOL, kind: "solana" });
  world.asked = [];
  const errors = [(await sync(w.id)).wallet.last_sync_error, (await sync(s.id)).wallet.last_sync_error].join(" ");
  expect(world.asked).toEqual(expect.arrayContaining(["api.etherscan.io", "mainnet.helius-rpc.com"]));
  expect(errors).toContain("api.etherscan.io");
  expect(errors).not.toContain("secret");
});

test("a Solana wallet counts SOL and known tokens in both token programs", async () => {
  const account = (mint: string, amount: string, decimals: number) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } } });
  const solana = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (!new URL(String(input)).hostname.includes("solana")) return fakeFetch(input, init);
    const { method, params } = JSON.parse(String(init!.body));
    if (method === "getBalance") return Response.json({ result: { value: 2_500_000_000 } });
    const old = params[1].programId.startsWith("Tokenkeg");
    return Response.json({ result: { value: old
      ? [account(USDC_SOL, "30000000", 6), account(USDC_SOL, "20000000", 6), account("J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", "1000000000", 9), account(SOL, "999999", 0)]
      : [] } });
  });
  vi.stubGlobal("fetch", solana);
  const w = await add({ address: SOL, kind: "solana", label: "Phantom" });
  expect((await sync(w.id)).wallet).toMatchObject({ value: 420, last_sync_status: "ok" });
  const h = await holdings(w.id);
  expect(Object.keys(h).sort()).toEqual(["JitoSOL", "SOL", "USDC"]);
  expect(h.USDC).toMatchObject({ quantity: 50, value: 50 });

  // Token requests fail while the SOL balance still loads.
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    (String(init?.body).includes("getTokenAccountsByOwner") ? status(403)() : solana(input, init))));
  const { wallet } = await sync(w.id);
  expect(wallet).toMatchObject({ value: 420, last_sync_status: "partial" });
  expect(wallet.last_sync_error).toContain("Solana tokens:");
});

test("a Hyperliquid wallet: spot, lent, staked, vaults, perps and trades add up", async () => {
  const w = await add({ address: EVM, kind: "hyperliquid" });
  const r = await sync(w.id);
  // 100 spot + 40 lent USDC, 10 HYPE at 50, perp account 1000, 5 staked HYPE, 25.5 in vaults.
  expect(r).toMatchObject({ trades_added: 3, wallet: { value: 140 + 500 + 1000 + 250 + 25.5, last_sync_status: "ok" } });
  const h = await holdings(w.id);
  expect(Object.keys(h).sort()).toEqual(["BTC-PERP", "ETH-PERP", "HL-VAULTS", "HYPE", "HYPE-STAKED", "USDC"]);
  expect(h.USDC).toMatchObject({ quantity: 140 + 1000 - 150 });
  expect(h.HYPE).toMatchObject({ quantity: 10, cost_basis: 300, gain: 200 });
  expect(h["BTC-PERP"]).toMatchObject({ quantity: 0.1, price: 90000, value: 200, gain: 200, asset_class: "Perps" });
  expect(h["ETH-PERP"]).toMatchObject({ quantity: -2, price: 3000, value: -50, gain: -50 });
  expect((await call("GET", `/accounts/${w.id}`)).body.account_name).toBe("Hyperliquid \u2014 0xabab\u2026abab");

  const { items, bought, fees } = (await call("GET", `/trades?account_id=${w.id}`)).body;
  expect(items.map((t: { asset: string }) => t.asset)).toEqual(["xyz:TSLA-PERP", "HYPE", "BTC-PERP"]);
  expect(items[2]).toMatchObject({ side: "buy", quantity: 0.1, price: 80000, notional_usd: 8000, fee: 2.5, trade_date: "2026-12-01", trade_ts_utc: "2026-12-01 23:30:00", tx_hash: null, raw_type: "Open Long", asset_class: "Perps" });
  expect(items[1]).toMatchObject({ side: "buy", asset_class: "Crypto", tx_hash: "0xfeed", fee_asset: "HYPE" });
  expect(bought).toBe(8300);
  // The fee paid in HYPE counts at what the HYPE cost.
  expect(fees).toBeCloseTo(2.5 + 0.1 + 0.3);

  expect(await sync(w.id)).toMatchObject({ trades_added: 0, wallet: { value: r.wallet.value } });
  expect((await call("GET", "/trades")).body.total).toBe(3);
});

test("a Hyperliquid wallet skips fills when that address already has a hyperliquid connector", async () => {
  await call("POST", "/sync/accounts", {
    source: "hyperliquid",
    rows: [{ account_id: `hyperliquid:${EVM.toLowerCase()}`, institution: "Hyperliquid", account_name: "Hyperliquid", account_type: "crypto", active: true }],
  });
  const w = await add({ address: EVM, kind: "hyperliquid" });
  expect(await sync(w.id)).toMatchObject({ trades_added: 0 });
  expect((await call("GET", `/trades?account_id=${w.id}`)).body.total).toBe(0);
});

test("unified and portfolio margin accounts do not count perp collateral twice", async () => {
  const w = await add({ address: EVM, kind: "hyperliquid" });
  world.hl.userAbstraction = "unifiedAccount";
  // Spot USDC already holds the collateral and the 150 of open profit. What is lent sits apart.
  expect((await sync(w.id)).wallet.value).toBe(140 + 500 + 250 + 25.5);
  expect((await holdings(w.id)).USDC).toMatchObject({ quantity: 140 - 150 });
  world.hl.userAbstraction = "portfolioMargin";
  expect((await sync(w.id)).wallet.value).toBe(100 + 500 + 250 + 25.5);
});

test("Hyperliquid parts fail one at a time", async () => {
  const w = await add({ address: EVM, kind: "hyperliquid" });
  const { value } = (await sync(w.id)).wallet;
  world.hl.delegatorSummary = status(403);
  world.hl.userFills = status(403);
  const { wallet } = await sync(w.id);
  expect(wallet).toMatchObject({ value, last_sync_status: "partial" });
  expect(wallet.last_sync_error).toMatch(/^Staking: .*Trades did not load: /);
  world.hosts["api.hyperliquid.xyz"] = () => new Response("<html>", { status: 200 });
  clearHyperliquid();
  expect((await sync(w.id)).wallet).toMatchObject({ value, last_sync_status: "error" });
});

test("sync all skips paused wallets and one failure never stops the rest", async () => {
  world.evm = { ethereum: [eth(1)] };
  const a = await add({ address: EVM, kind: "evm" });
  const b = await add({ address: SOL, kind: "solana" });
  const c = await add({ address: EVM2, kind: "hyperliquid" });
  const paused = await add({ address: EVM2, kind: "evm" });
  await call("PATCH", `/wallets/${paused.id}`, { enabled: false });
  const { status: code, body } = await call("POST", "/wallets/sync", {});
  expect(code).toBe(200);
  expect(body).toMatchObject({ ok: 2, partial: 0, failed: 1, waiting: 0, trades_added: 3 });
  const by = Object.fromEntries(body.items.map((w: { id: string; last_sync_status: string }) => [w.id, w.last_sync_status]));
  expect(by).toEqual({ [a.id]: "ok", [b.id]: "error", [c.id]: "ok", [paused.id]: null });
}, 20_000);

test("names and types changed in the app survive a sync, and labels rename the account", async () => {
  world.evm = { ethereum: [eth(1)] };
  const w = await add({ address: EVM, kind: "evm", label: "Loan wallet" });
  await sync(w.id);
  expect((await call("GET", `/accounts/${w.id}`)).body.kind).toBe("crypto");
  await call("PATCH", `/accounts/${w.id}`, { nickname: "Vault", kind: "investment", include_in_net_worth: false, institution: "Ledger" });
  await call("PATCH", `/wallets/${w.id}`, { label: "Renamed" });
  await sync(w.id);
  expect((await call("GET", `/accounts/${w.id}`)).body).toMatchObject({
    name: "Vault", account_name: "Wallet \u2014 Renamed", kind: "investment", include_in_net_worth: false, institution: "Ledger",
  });
});

test("removing, erasing and clearing the sample treat wallets correctly", async () => {
  world.evm = { ethereum: [eth(1)] };
  const w = await add({ address: EVM, kind: "evm" });
  const h = await add({ address: EVM, kind: "hyperliquid" });
  await sync(w.id);
  await sync(h.id);
  await call("POST", "/data/reload-sample", {});
  await call("POST", "/data/clear-sample", {});
  expect((await call("GET", "/wallets")).body.items).toHaveLength(2);
  expect((await call("GET", "/accounts")).body.items).toHaveLength(2);

  await call("DELETE", `/wallets/${h.id}`);
  expect((await call("GET", "/trades")).body.total).toBe(0);
  // Deleting the account stops tracking too, or the next sync would bring it back.
  await call("DELETE", `/accounts/${w.id}`);
  expect((await call("GET", "/wallets")).body.items).toEqual([]);
  expect((await call("GET", "/data")).body).toMatchObject({ accounts: 0, positions: 0, balances: 0, trades: 0 });

  await add({ address: EVM, kind: "evm" });
  await call("POST", "/data/erase", { confirm: "erase everything" });
  expect((await call("GET", "/wallets")).body.items).toEqual([]);
});

test("a wallet removed while it syncs does not come back", async () => {
  world.evm = { ethereum: [eth(1)] };
  const w = await add({ address: EVM, kind: "evm", chains: ["ethereum"] });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).includes("publicnode")) await call("DELETE", `/wallets/${w.id}`);
    return fakeFetch(input, init);
  }));
  expect((await call("POST", `/wallets/${w.id}/sync`, {})).status).toBe(404);
  expect((await call("GET", "/accounts")).body.items).toEqual([]);
});

test("an account that already holds the same address is pointed out", async () => {
  await call("POST", "/accounts", { account_name: "hl 0xabab\u2026abab", kind: "crypto", balance: 5 });
  const w = await add({ address: EVM, kind: "hyperliquid" });
  expect(w.also_in).toMatchObject([{ name: "hl 0xabab\u2026abab" }]);
  expect((await add({ address: EVM2, kind: "hyperliquid" })).also_in).toEqual([]);
});

test("a stock keeps its class when a wallet trades a token of the same name", async () => {
  world.hl.spotMetaAndAssetCtxs = [
    { universe: [{ name: "@1", tokens: [1, 0] }], tokens: [{ name: "USDC", index: 0 }, { name: "AAPL", index: 1 }] },
    [{ coin: "@1", midPx: "200", dayNtlVlm: "5000" }],
  ];
  world.hl.userFills = [{ ...HL.userFills[1], coin: "@1" }];
  await call("POST", "/sync/batch", { source: "broker", trades: [{ account_id: "b", asset: "AAPL", asset_class: "Stock", trade_date: "2020-01-01", side: "buy" }], positions: [{ account_id: "b", snapshot_date: "2026-01-01", asset: "AAPL", quantity: 1, value_usd: 200 }] });
  await sync((await add({ address: EVM, kind: "hyperliquid" })).id);
  expect((await holdings("b")).AAPL).toMatchObject({ asset_class: "Stocks" });
});

test("the MCP tools and the OpenAPI document cover wallets", async () => {
  world.evm = { ethereum: [eth(1)] };
  const run = async (name: string, args: object) => (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).body.result;
  const added = (await run("add_wallet", { address: EVM, kind: "evm", label: "From chat" })).structuredContent;
  expect(added.wallet).toMatchObject({ label: "From chat", value: 2000, last_sync_status: "ok" });
  expect((await run("list_wallets", {})).structuredContent).toMatchObject({ total_value: 2000, items: [{ id: added.wallet.id }] });
  expect((await run("sync_wallets", {})).structuredContent).toMatchObject({ ok: 1 });
  expect((await run("sync_wallets", { wallet_id: added.wallet.id })).structuredContent.wallet.value).toBe(2000);
  expect(await run("add_wallet", { address: "0x12", kind: "evm" })).toMatchObject({ isError: true });
  const { tools } = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result;
  expect(tools.find((t: { name: string }) => t.name === "sync_wallets").annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true, idempotentHint: true });

  const { paths } = (await call("GET", "/openapi.json")).body;
  expect(Object.entries(paths).filter(([p]) => p.startsWith("/wallets")).map(([p, m]) => [p, Object.keys(m as object).sort()])).toEqual([
    ["/wallets", ["get", "post"]], ["/wallets/sync", ["post"]], ["/wallets/{wallet_id}", ["delete", "get", "patch"]], ["/wallets/{wallet_id}/sync", ["post"]],
  ]);
  expect(paths["/wallets"].post.requestBody.content["application/json"].schema.properties.kind.enum).toEqual(["evm", "solana", "hyperliquid"]);
});
