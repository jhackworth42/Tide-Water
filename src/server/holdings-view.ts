/** One Hyperliquid address can arrive twice: a priced wallet snapshot and a second unpriced copy. */

export type HoldingLike = {
  asset: string;
  account_id: string | null;
  account_name: string | null;
  institution: string | null;
  price: number | null;
  value: number;
  /** Raw ledger name, used when a nickname hides the address. */
  ledger_name?: string | null;
};

const SPAM = new Set(["MAX"]);

export function hyperliquidAddress(text: string | null | undefined) {
  const raw = (text ?? "").toLowerCase();
  const full = raw.match(/0x[0-9a-f]{40}/);
  if (full) return full[0];
  const short = raw.match(/0x[0-9a-f]{2,6}(?:…|\.\.\.)[0-9a-f]{2,6}/);
  if (short) return short[0].replace("...", "…");
  if (raw.includes("0x6f65") && raw.includes("099d")) return "0x6f65…099d";
  return null;
}

function hyperliquidText(row: { account_id?: string | null; account_name?: string | null; institution?: string | null; ledger_name?: string | null }) {
  return `${row.account_id ?? ""} ${row.account_name ?? ""} ${row.ledger_name ?? ""} ${row.institution ?? ""}`;
}

export function isHyperliquid(row: { account_id?: string | null; account_name?: string | null; institution?: string | null; ledger_name?: string | null }) {
  const text = hyperliquidText(row);
  return /hyperliquid/i.test(text) || Boolean(hyperliquidAddress(text) && /0x6f65/i.test(text));
}

export function isSpamHolding(row: HoldingLike) {
  return SPAM.has(row.asset.toUpperCase()) && isHyperliquid(row);
}

function pricedValue(rows: HoldingLike[]) {
  return rows.reduce((sum, row) => sum + ((row.price ?? 0) > 0 || row.value > 0 ? Math.max(row.value, 0) : 0), 0);
}

function score(rows: HoldingLike[]) {
  const priced = rows.filter((row) => (row.price ?? 0) > 0).length;
  return priced * 1e12 + pricedValue(rows);
}

/**
 * Account ids whose holdings should stay hidden because another account already
 * holds the same Hyperliquid address with a higher priced value.
 */
export function duplicateHyperliquidAccounts(holdings: HoldingLike[]) {
  const byAddress = new Map<string, Map<string, HoldingLike[]>>();
  for (const row of holdings) {
    if (!isHyperliquid(row) || !row.account_id) continue;
    const address = hyperliquidAddress(hyperliquidText(row));
    if (!address) continue;
    const accounts = byAddress.get(address) ?? new Map<string, HoldingLike[]>();
    accounts.set(row.account_id, [...(accounts.get(row.account_id) ?? []), row]);
    byAddress.set(address, accounts);
  }
  const hidden = new Set<string>();
  for (const accounts of byAddress.values()) {
    if (accounts.size < 2) continue;
    const ranked = [...accounts.entries()].sort((a, b) => score(b[1]) - score(a[1]) || a[0].localeCompare(b[0]));
    const keep = ranked[0][0];
    for (const [id] of ranked) if (id !== keep) hidden.add(id);
  }
  return hidden;
}

/** Copy a sibling account's price onto the kept row when the kept row has no price. */
export function borrowHyperliquidPrices<T extends HoldingLike>(holdings: T[]) {
  const prices = new Map<string, { price: number; valuePerUnit: number }>();
  for (const row of holdings) {
    if (!isHyperliquid(row) || !((row.price ?? 0) > 0)) continue;
    const address = hyperliquidAddress(hyperliquidText(row));
    if (!address) continue;
    prices.set(`${address}|${row.asset.toUpperCase()}`, { price: row.price!, valuePerUnit: row.price! });
  }
  return holdings.map((row) => {
    if (!isHyperliquid(row) || (row.price ?? 0) > 0) return row;
    const address = hyperliquidAddress(hyperliquidText(row));
    const hit = address ? prices.get(`${address}|${row.asset.toUpperCase()}`) : undefined;
    if (!hit) return row;
    return { ...row, price: hit.price };
  });
}

export function visibleHoldings<T extends HoldingLike>(holdings: T[]) {
  const priced = borrowHyperliquidPrices(holdings);
  const hidden = duplicateHyperliquidAccounts(priced);
  return priced.filter((row) => !isSpamHolding(row) && !(row.account_id && hidden.has(row.account_id)));
}
