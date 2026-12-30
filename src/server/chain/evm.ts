import { CHAIN_LABEL, type EvmChain } from "@/lib/wallets";
import { ChainError, fetchJson, firstOf, reasonOf, rpcCall } from "./http";
import type { Held, WalletRead } from "./types";

type Token = { symbol: string; address: string; decimals: number };
type Chain = { id: number; alchemy: string; native: string; rpcs: string[]; tokens: Token[] };

/** Names and price ids by symbol. A symbol means the same asset on every chain, so its balances can be added up. */
const ASSETS: Record<string, { name: string; price_id: string }> = {
  ETH: { name: "Ether", price_id: "ethereum" },
  POL: { name: "Polygon", price_id: "polygon-ecosystem-token" },
  HYPE: { name: "Hyperliquid", price_id: "hyperliquid" },
  WETH: { name: "Wrapped Ether", price_id: "weth" },
  WHYPE: { name: "Wrapped HYPE", price_id: "wrapped-hype" },
  USDC: { name: "USD Coin", price_id: "usd-coin" },
  "USDC.e": { name: "Bridged USD Coin", price_id: "bridged-usdc-polygon-pos-bridge" },
  USDT: { name: "Tether", price_id: "tether" },
  DAI: { name: "Dai", price_id: "dai" },
  USDe: { name: "Ethena USDe", price_id: "ethena-usde" },
  WBTC: { name: "Wrapped Bitcoin", price_id: "wrapped-bitcoin" },
  cbBTC: { name: "Coinbase Wrapped BTC", price_id: "coinbase-wrapped-btc" },
  UBTC: { name: "Unit Bitcoin", price_id: "unit-bitcoin" },
  UETH: { name: "Unit Ethereum", price_id: "unit-ethereum" },
  stETH: { name: "Lido Staked Ether", price_id: "staked-ether" },
  wstETH: { name: "Lido Wrapped Staked Ether", price_id: "wrapped-steth" },
  cbETH: { name: "Coinbase Staked Ether", price_id: "coinbase-wrapped-staked-eth" },
  AAVE: { name: "Aave", price_id: "aave" },
  stkAAVE: { name: "Staked Aave", price_id: "aave" },
  "3Crv": { name: "Curve 3pool", price_id: "ethereum:0x6c3F90f043a72FA612cbac8115EE7e52BDe6E490" },
  kHYPE: { name: "Kinetic Staked HYPE", price_id: "kinetic-staked-hype" },
  ARB: { name: "Arbitrum", price_id: "arbitrum" },
  OP: { name: "Optimism", price_id: "optimism" },
};

const t = (symbol: string, address: string, decimals = 18): Token => ({ symbol, address, decimals });
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf";
const L2_WETH = "0x4200000000000000000000000000000000000006";

const CHAINS: Record<EvmChain, Chain> = {
  ethereum: {
    id: 1, alchemy: "eth-mainnet", native: "ETH",
    rpcs: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://cloudflare-eth.com", "https://1rpc.io/eth"],
    tokens: [
      t("USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6), t("USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6),
      t("DAI", "0x6B175474E89094C44Da98b954EedeAC495271d0F"), t("WETH", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"),
      t("WBTC", "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", 8), t("cbBTC", CBBTC, 8),
      t("stETH", "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84"), t("wstETH", "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"),
      t("cbETH", "0xBe9895146f7AF43049ca1c1AE358B0541Ea49704"), t("ARB", "0xB50721BCf8d664c30412Cfbc6cf7a15145234ad1"),
      t("AAVE", "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"), t("stkAAVE", "0x4da27a545c0c5B758a6BA100e3a049001de870f5"),
      t("3Crv", "0x6c3F90f043a72FA612cbac8115EE7e52BDe6E490"),
    ],
  },
  arbitrum: {
    id: 42161, alchemy: "arb-mainnet", native: "ETH",
    rpcs: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com"],
    tokens: [
      t("USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6), t("USDC.e", "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", 6),
      t("USDT", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", 6), t("DAI", "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"),
      t("WETH", "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"), t("WBTC", "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", 8),
      t("cbBTC", CBBTC, 8), t("wstETH", "0x5979D7b546E38E414F7E9822514be443A4800529"),
      t("cbETH", "0x1DEBd73E752bEaF79865Fd6446b0c970EaE7732f"), t("ARB", "0x912CE59144191C1204E64559FE8253a0e49E6548"),
    ],
  },
  base: {
    id: 8453, alchemy: "base-mainnet", native: "ETH",
    rpcs: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    tokens: [
      t("USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6), t("USDC.e", "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", 6),
      t("USDT", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", 6), t("DAI", "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb"),
      t("WETH", L2_WETH), t("WBTC", "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", 8), t("cbBTC", CBBTC, 8),
      t("wstETH", "0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452"), t("cbETH", "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22"),
    ],
  },
  optimism: {
    id: 10, alchemy: "opt-mainnet", native: "ETH",
    rpcs: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com"],
    tokens: [
      t("USDC", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", 6), t("USDC.e", "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", 6),
      t("USDT", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", 6), t("USDT", "0x01bFF41798a0BcF287b996046Ca68b395DbC1071", 6),
      t("DAI", "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"), t("WETH", L2_WETH),
      t("WBTC", "0x68f180fcCe6836688e9084f035309E29Bf0A2095", 8), t("wstETH", "0x1F32b1c2345538c0c6f582fCB022739c4A194Ebb"),
      t("cbETH", "0xadDb6A0412DE1BA0F936DCaeb8Aaa24578dcF3B2"), t("OP", "0x4200000000000000000000000000000000000042"),
    ],
  },
  polygon: {
    id: 137, alchemy: "polygon-mainnet", native: "POL",
    rpcs: ["https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org"],
    tokens: [
      t("USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6), t("USDC.e", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", 6),
      t("USDT", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6), t("DAI", "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063"),
      t("WETH", "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619"), t("WBTC", "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", 8),
      t("wstETH", "0x03b54A6e9a984069379fae1a4fC4dBAE93B3bCCD"),
    ],
  },
  hyperevm: {
    id: 999, alchemy: "hyperliquid-mainnet", native: "HYPE",
    rpcs: ["https://rpc.hyperliquid.xyz/evm", "https://hyperliquid.drpc.org", "https://rpc.hyperlend.finance"],
    tokens: [
      t("WHYPE", "0x5555555555555555555555555555555555555555"), t("USDC", "0xb88339CB7199b77E23DB6E890353E22632Ba630f", 6),
      t("USDT", "0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb", 6), t("USDe", "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"),
      t("UBTC", "0x9FDBdA0A5e284c32744D2f17Ee5c74B284993463", 8), t("UETH", "0xBe6727B535545C67d5cAa73dEa54865B92CF7907"),
      t("kHYPE", "0xfD739d4e423301CE9385c1fb8850539D657C296D"),
    ],
  },
};

/** Multicall3 has this address on every chain here. One call reads every balance at the same block. */
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const word = (n: number | bigint) => n.toString(16).padStart(64, "0");
const pad = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");

/** Calldata for `aggregate3([(target, allowFailure, callData)])`: the native balance, then each token's. */
export function encodeBalances(owner: string, tokens: Token[]) {
  const calls = [
    { to: MULTICALL, data: `4d2301cc${pad(owner)}` },
    ...tokens.map((x) => ({ to: x.address, data: `70a08231${pad(owner)}` })),
  ];
  // Every call has 36 bytes of data, padded to 64, so each encoded tuple is six words.
  const size = 6 * 32;
  const offsets = calls.map((_, i) => word(calls.length * 32 + i * size)).join("");
  const tuples = calls.map((c) => pad(c.to) + word(1) + word(96) + word(36) + c.data.padEnd(128, "0")).join("");
  return `0x82ad56cb${word(32)}${word(calls.length)}${offsets}${tuples}`;
}

/** Reads the `(bool success, bytes returnData)[]` that `aggregate3` returns. */
export function decodeBalances(hex: string, count: number): bigint[] {
  const bad = () => new ChainError("the balances could not be read");
  if (!/^0x([0-9a-f]{64})+$/i.test(hex)) throw bad();
  const at = (byte: number) => {
    const w = hex.slice(2 + byte * 2, 2 + byte * 2 + 64);
    if (w.length !== 64) throw bad();
    return BigInt(`0x${w}`);
  };
  const start = Number(at(0));
  if (Number(at(start)) !== count) throw bad();
  return Array.from({ length: count }, (_, i) => {
    const item = start + 32 + Number(at(start + 32 + i * 32));
    const data = item + Number(at(item + 32));
    if (at(item) !== BigInt(1) || Number(at(data)) < 32) throw bad();
    return at(data + 32);
  });
}

async function viaEtherscan(chain: Chain, data: string, key: string, signal?: AbortSignal) {
  const reply = await fetchJson<{ result?: unknown }>(`https://api.etherscan.io/v2/api?chainid=${chain.id}`, {
    form: { module: "proxy", action: "eth_call", to: MULTICALL, data, tag: "latest", apikey: key }, signal,
  });
  if (typeof reply.result !== "string" || !reply.result.startsWith("0x")) throw new ChainError("api.etherscan.io refused the request");
  return reply.result;
}

async function readChain(name: EvmChain, address: string, signal?: AbortSignal): Promise<Held[]> {
  const chain = CHAINS[name];
  const data = encodeBalances(address, chain.tokens);
  const decode = (hex: string) => decodeBalances(hex, chain.tokens.length + 1);
  const viaRpc = (url: string) => async () => decode(await rpcCall<string>(url, "eth_call", [{ to: MULTICALL, data }, "latest"], signal));
  const alchemy = process.env.ALCHEMY_API_KEY?.trim();
  const etherscan = process.env.ETHERSCAN_API_KEY?.trim();
  const balances = await firstOf([
    ...(alchemy ? [viaRpc(`https://${chain.alchemy}.g.alchemy.com/v2/${encodeURIComponent(alchemy)}`)] : []),
    ...chain.rpcs.map(viaRpc),
    ...(etherscan ? [async () => decode(await viaEtherscan(chain, data, etherscan, signal))] : []),
  ], signal);
  return [t(chain.native, "", 18), ...chain.tokens].flatMap((token, i) => {
    if (balances[i] === BigInt(0)) return [];
    const quantity = Number(balances[i]) / 10 ** token.decimals;
    return [{ asset: token.symbol, ...ASSETS[token.symbol], quantity, price: null }];
  });
}

export async function readEvm(address: string, chains: EvmChain[], signal?: AbortSignal): Promise<WalletRead> {
  const sections = await Promise.all(chains.map(async (key) => {
    try {
      return { key, label: CHAIN_LABEL[key], holdings: await readChain(key, address, signal) };
    } catch (error) {
      return { key, label: CHAIN_LABEL[key], error: reasonOf(error) };
    }
  }));
  return { sections, trades: [], warnings: [] };
}
