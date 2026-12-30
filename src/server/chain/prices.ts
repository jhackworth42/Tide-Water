import { ChainError, fetchJson } from "./http";

const FRESH = 60_000;
const STALE = 60 * 60_000;
const cache = new Map<string, { usd: number; at: number }>();
export const clearPrices = () => cache.clear();

const usable = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

async function fromLlama(ids: string[], signal?: AbortSignal) {
  const key = (id: string) => (id.includes(":") ? id : `coingecko:${id}`);
  const { coins } = await fetchJson<{ coins?: Record<string, { price?: number }> }>(
    `https://coins.llama.fi/prices/current/${ids.map(key).join(",")}`, { signal },
  );
  return ids.map((id) => [id, coins?.[key(id)]?.price] as const);
}

async function fromCoinGecko(ids: string[], signal?: AbortSignal) {
  const gecko = ids.filter((id) => !id.includes(":"));
  if (gecko.length === 0) return [];
  const coins = await fetchJson<Record<string, { usd?: number }>>(
    `https://api.coingecko.com/api/v3/simple/price?ids=${gecko.join(",")}&vs_currencies=usd`, { signal },
  );
  return gecko.map((id) => [id, coins?.[id]?.usd] as const);
}

/**
 * US dollar prices by CoinGecko id. An id with no price is left out, and nothing here
 * throws: a price outage must not lose the balances. `old` lists ids answered from a
 * price more than a minute old because no source could give a new one.
 */
export async function getPrices(ids: string[], signal?: AbortSignal): Promise<{ prices: Map<string, number>; old: string[] }> {
  const wanted = [...new Set(ids)];
  const age = (id: string) => Date.now() - (cache.get(id)?.at ?? 0);
  for (const source of [fromLlama, fromCoinGecko]) {
    const missing = wanted.filter((id) => age(id) > FRESH);
    if (missing.length === 0) break;
    try {
      for (const [id, usd] of await source(missing, signal)) if (usable(usd)) cache.set(id, { usd, at: Date.now() });
    } catch (error) {
      if (!(error instanceof ChainError)) console.error("price lookup failed", error instanceof Error ? error.message : "unknown error");
    }
  }
  const known = wanted.filter((id) => age(id) < STALE);
  return { prices: new Map(known.map((id) => [id, cache.get(id)!.usd])), old: known.filter((id) => age(id) > FRESH) };
}
