/** Sector for a ticker when the ledger does not store one. Unknown assets stay Unclassified. */
const SECTORS: Record<string, string> = {
  AAPL: "Technology", MSFT: "Technology", NVDA: "Technology", AVGO: "Technology", AMD: "Technology", CRM: "Technology",
  ORCL: "Technology", ADBE: "Technology", CSCO: "Technology", INTC: "Technology", QCOM: "Technology", TXN: "Technology",
  AMZN: "Consumer discretionary", TSLA: "Consumer discretionary", HD: "Consumer discretionary", MCD: "Consumer discretionary",
  NKE: "Consumer discretionary", SBUX: "Consumer discretionary", LOW: "Consumer discretionary",
  GOOGL: "Communication", GOOG: "Communication", META: "Communication", NFLX: "Communication", DIS: "Communication",
  JPM: "Financials", BAC: "Financials", WFC: "Financials", GS: "Financials", MS: "Financials", V: "Financials", MA: "Financials",
  BRK: "Financials", "BRK.B": "Financials", AXP: "Financials",
  UNH: "Health care", JNJ: "Health care", LLY: "Health care", ABBV: "Health care", MRK: "Health care", PFE: "Health care", TMO: "Health care",
  XOM: "Energy", CVX: "Energy", COP: "Energy",
  PG: "Consumer staples", KO: "Consumer staples", PEP: "Consumer staples", COST: "Consumer staples", WMT: "Consumer staples",
  CAT: "Industrials", GE: "Industrials", HON: "Industrials", UPS: "Industrials", BA: "Industrials",
  LIN: "Materials", SHW: "Materials",
  NEE: "Utilities", DUK: "Utilities",
  PLD: "Real estate", AMT: "Real estate",
  VOO: "US large cap", SPY: "US large cap", IVV: "US large cap",
  VTI: "Broad market", SCHB: "Broad market", ITOT: "Broad market", SPTM: "Broad market",
  QQQ: "Tech-heavy index", QQQM: "Tech-heavy index", VUG: "US growth", VTV: "US value",
  VXUS: "International", IXUS: "International", EFA: "International", VEA: "International", EEM: "Emerging markets", VWO: "Emerging markets",
  BND: "Bonds", AGG: "Bonds", VBTLX: "Bonds", BNDX: "Bonds",
  VNQ: "Real estate",
  BTC: "Crypto", ETH: "Crypto", SOL: "Crypto",
};

export function sectorFor(asset: string, assetClass: string) {
  const key = asset.toUpperCase().replace(/-USD$/, "").replace(/-PERP$/, "");
  if (SECTORS[key]) return SECTORS[key];
  if (assetClass === "Crypto" || assetClass === "Perps" || assetClass === "Cryptocurrency") return "Crypto";
  if (assetClass === "Bonds") return "Bonds";
  if (assetClass === "Cash") return "Cash";
  if (assetClass === "Funds" || assetClass === "ETFs") return "Diversified funds";
  return "Unclassified";
}
