import { ChainError, firstOf, reasonOf, rpcCall, withRetry } from "./http";
import type { Held, Section, WalletRead } from "./types";

/** Only known mints count. Anyone can send a worthless token named "USDC" to any wallet. */
const MINTS: Record<string, [asset: string, name: string, price_id: string]> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: ["USDC", "USD Coin", "usd-coin"],
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: ["USDT", "Tether", "tether"],
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": ["PYUSD", "PayPal USD", "paypal-usd"],
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: ["USDS", "USDS", "usds"],
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: ["JitoSOL", "Jito Staked SOL", "jito-staked-sol"],
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: ["mSOL", "Marinade Staked SOL", "msol"],
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: ["bSOL", "BlazeStake Staked SOL", "blazestake-staked-sol"],
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: ["JupSOL", "Jupiter Staked SOL", "jupiter-staked-sol"],
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: ["JUP", "Jupiter", "jupiter-exchange-solana"],
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: ["JTO", "Jito", "jito-governance-token"],
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": ["RAY", "Raydium", "raydium"],
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: ["PYTH", "Pyth Network", "pyth-network"],
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: ["BONK", "Bonk", "bonk"],
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: ["WIF", "dogwifhat", "dogwifcoin"],
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": ["WETH", "Wrapped Ether", "weth"],
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": ["WBTC", "Wrapped Bitcoin", "wrapped-bitcoin"],
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: ["cbBTC", "Coinbase Wrapped BTC", "coinbase-wrapped-btc"],
  So11111111111111111111111111111111111111112: ["SOL", "Solana", "solana"],
};
const PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const PUBLIC = ["https://api.mainnet-beta.solana.com", "https://api.mainnet.solana.com"];
// Answers balance requests but not token ones.
const BALANCE_ONLY = ["https://solana-rpc.publicnode.com"];

function ask<T>(method: string, params: unknown[], extra: string[], signal?: AbortSignal) {
  const helius = process.env.HELIUS_API_KEY?.trim();
  const urls = [...(helius ? [`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(helius)}`] : []), ...PUBLIC, ...extra];
  return firstOf(urls.map((url) => () => withRetry(() => rpcCall<{ value: T }>(url, method, params, signal), signal)), signal);
}

type TokenAccount = { account?: { data?: { parsed?: { info?: { mint?: string; tokenAmount?: { amount: string; decimals: number } } } } } };

export async function readSolana(address: string, signal?: AbortSignal): Promise<WalletRead> {
  const section = async (key: string, label: string, read: () => Promise<Held[]>): Promise<Section> => {
    try {
      return { key, label, holdings: await read() };
    } catch (error) {
      return { key, label, error: reasonOf(error) };
    }
  };
  const sections = await Promise.all([
    section("sol", "SOL balance", async () => {
      const { value } = await ask<number>("getBalance", [address], BALANCE_ONLY, signal);
      if (typeof value !== "number") throw new ChainError("the balance could not be read");
      return value > 0 ? [{ asset: "SOL", name: "Solana", price_id: "solana", quantity: value / 1e9, price: null }] : [];
    }),
    section("tokens", "Solana tokens", async () => {
      const found = await Promise.all(PROGRAMS.map((programId) =>
        ask<TokenAccount[]>("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }], [], signal)));
      // A wallet can hold one token in several accounts.
      const totals = new Map<string, number>();
      for (const { value } of found) {
        if (!Array.isArray(value)) throw new ChainError("the token balances could not be read");
        for (const { account } of value) {
          const info = account?.data?.parsed?.info;
          if (!info?.mint || !info.tokenAmount || !Object.hasOwn(MINTS, info.mint)) continue;
          const amount = Number(info.tokenAmount.amount) / 10 ** info.tokenAmount.decimals;
          if (amount > 0) totals.set(info.mint, (totals.get(info.mint) ?? 0) + amount);
        }
      }
      return [...totals].map(([mint, quantity]) => {
        const [asset, name, price_id] = MINTS[mint];
        return { asset, name, price_id, quantity, price: null };
      });
    }),
  ]);
  return { sections, trades: [], warnings: [] };
}
