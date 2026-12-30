export const ASSET_BUCKETS = ["cash", "stocks", "crypto", "other", "unclassified"] as const;
export type AssetBucket = (typeof ASSET_BUCKETS)[number];

export const ASSET_BUCKET_LABEL: Record<AssetBucket, string> = {
  cash: "Cash",
  stocks: "Stocks & ETFs",
  crypto: "Crypto",
  other: "Retirement funds/other",
  unclassified: "Unclassified",
};

const STABLE = /^(USDC|USDT|USDT0|USDH|USDE|DAI|PYUSD|USD)$/i;
const CASH_ASSET = /^(CASH|USD|SPAXX|FDRXX|VMFXX|SWVXX|SPRXX|FZFXX|CORE|QACDS)$/i;
const CRYPTO = /^(BTC|ETH|SOL|DOGE|ADA|AVAX|MATIC|POL|LINK|DOT|XRP|LTC|ZEC|HYPE|BCH|XLM|ATOM|UNI|AAVE|STKAAVE|SHIB|WBTC|CBBTC|WETH|STETH|WSTETH|CBETH|UBTC|UETH|USOL|KHYPE|WHYPE|ARB|OP|3CRV)$/i;
const FUND = /fund|target|retire|index|trust|bond|income|2050|2055|2060|2065|collective/i;

export function isCoinbaseAccount(account: { institution?: string | null; name?: string | null; account_name?: string | null }) {
  return /coinbase/i.test(`${account.institution ?? ""} ${account.name ?? ""} ${account.account_name ?? ""}`);
}

export function isVanguardAccount(account: { institution?: string | null; name?: string | null; account_name?: string | null }) {
  return /vanguard/i.test(`${account.institution ?? ""} ${account.name ?? ""} ${account.account_name ?? ""}`);
}

/** Where one holding sits in the by-asset view. Stablecoins count as cash. */
export function bucketForHolding(asset: string, assetClass: string | null | undefined, assetName?: string | null): AssetBucket {
  const symbol = asset.trim();
  const klass = (assetClass ?? "").toLowerCase();
  const name = assetName ?? "";
  if (STABLE.test(symbol) || CASH_ASSET.test(symbol) || klass === "cash" || /money market|cash/i.test(name)) return "cash";
  if (klass === "crypto" || CRYPTO.test(symbol) || /crypto/i.test(klass)) return "crypto";
  if (klass === "stocks" || klass === "etfs" || klass === "stock" || klass === "etf") return "stocks";
  if (klass === "funds" || klass === "bonds" || FUND.test(name) || FUND.test(symbol)) return "other";
  if (/^[A-Z]{1,5}$/.test(symbol) && !CRYPTO.test(symbol)) return "stocks";
  return "other";
}
