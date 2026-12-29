/** One Hyperliquid address can arrive twice: a priced wallet snapshot and a second $0 copy. */

export type HoldingLike = {
  asset: string;
  account_id: string | null;
  account_name: string | null;
  institution: string | null;
  price: number | null;
  value: number;
};

const SPAM = new Set(["MAX"]);

export function hyperliquidAddress(text: string | null | undefined) {
  const raw = (text ?? "").toLowerCase();
  const full = raw.match(/0x[0-9a-f]{40}/);
  if (full) return full[0];
  const short = raw.match(/0x[0-9a-f]{2,6}(?:…|\.\.\.)[0-9a-f]{2,6}/);
  return short ? short[0].replace("...", "…") : null;
}

function hyperliquidText(row: { account_id?: string | null; account_name?: string | null; institution?: string | null }) {
  return `${row.account_id ?? ""} ${row.account_name ?? ""} ${row.institution ?? ""}`;
}

export function isHyperliquid(row: { account_id?: string | null; account_name?: string | null; institution?: string | null }) {
  return /hyperliquid/i.test(hyperliquidText(row)) || Boolean(hyperliquidAddress(hyperliquidText(row)) && /hyperliquid|0x6f65/i.test(hyperliquidText(row)));
}

export function isSpamHolding(row: HoldingLike) {
  return SPAM.has(row.asset.toUpperCase()) && isHyperliquid(row);
}

function priced(rows: HoldingLike[]) {
  return rows.some((row) => (row.price != null && row.price > 0) || row.value > 0);
}

/**
 * Account ids whose holdings should stay hidden because another account already
 * holds the same Hyperliquid address with prices.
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
    const ranked = [...accounts.entries()].sort((a, b) => Number(priced(b[1])) - Number(priced(a[1])) || b[1].reduce((s, r) => s + r.value, 0) - a[1].reduce((s, r) => s + r.value, 0));
    const keep = ranked.find(([, rows]) => priced(rows))?.[0] ?? ranked[0][0];
    for (const [id] of ranked) if (id !== keep) hidden.add(id);
  }
  return hidden;
}

export function visibleHoldings<T extends HoldingLike>(holdings: T[]) {
  const hidden = duplicateHyperliquidAccounts(holdings);
  return holdings.filter((row) => !isSpamHolding(row) && !(row.account_id && hidden.has(row.account_id)));
}
