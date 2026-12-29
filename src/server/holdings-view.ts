/** One Hyperliquid address can arrive twice: the canonical hyperliquid source and a wallet copy. */

export type HoldingLike = {
  asset: string;
  account_id: string | null;
  account_name: string | null;
  institution: string | null;
  price: number | null;
  value: number;
  source?: string | null;
  /** Raw ledger name, used when a nickname hides the address. */
  ledger_name?: string | null;
};

export type AccountLike = {
  account_id: string;
  account_name: string | null;
  institution: string | null;
  source: string | null;
  nickname?: string | null;
  wallet_address?: string | null;
};

const SPAM = new Set(["MAX"]);
const ASSET_ALIAS: Record<string, string> = { UBTC: "BTC", UETH: "ETH", USOL: "SOL" };

export function normalizeHyperliquidAsset(asset: string) {
  const perp = /-PERP$/i.test(asset);
  const base = perp ? asset.slice(0, -5) : asset;
  const mapped = ASSET_ALIAS[base.toUpperCase()] ?? base;
  return perp ? `${mapped}-PERP` : mapped;
}

function shortAddress(full: string) {
  return `${full.slice(0, 6)}…${full.slice(-4)}`;
}

/** Full and shortened forms of every address in the text, so the two copies group together. */
export function hyperliquidKeys(text: string | null | undefined) {
  const raw = (text ?? "").toLowerCase();
  const keys = new Set<string>();
  for (const full of raw.match(/0x[0-9a-f]{40}/g) ?? []) {
    keys.add(full);
    keys.add(shortAddress(full));
  }
  for (const short of raw.match(/0x[0-9a-f]{2,6}(?:…|\.\.\.)[0-9a-f]{2,6}/g) ?? []) {
    keys.add(short.replace("...", "…"));
  }
  if (raw.includes("0x6f65") && raw.includes("099d")) keys.add("0x6f65…099d");
  return [...keys];
}

export function hyperliquidAddress(text: string | null | undefined) {
  return hyperliquidKeys(text).find((key) => key.includes("…")) ?? hyperliquidKeys(text)[0] ?? null;
}

function hyperliquidText(row: { account_id?: string | null; account_name?: string | null; institution?: string | null; ledger_name?: string | null; nickname?: string | null; wallet_address?: string | null }) {
  return `${row.account_id ?? ""} ${row.account_name ?? ""} ${row.ledger_name ?? ""} ${row.nickname ?? ""} ${row.institution ?? ""} ${row.wallet_address ?? ""}`;
}

export function hyperliquidTextFor(row: { account_id?: string | null; account_name?: string | null; institution?: string | null; ledger_name?: string | null; nickname?: string | null; wallet_address?: string | null }) {
  return hyperliquidText(row);
}

/** An EVM wallet can share the address and still hold separate on-chain balances. */
export function isEvmWallet(row: { account_name?: string | null; institution?: string | null; ledger_name?: string | null; nickname?: string | null }) {
  const text = `${row.account_name ?? ""} ${row.ledger_name ?? ""} ${row.nickname ?? ""} ${row.institution ?? ""}`;
  return /evm wallet/i.test(text) || /^wallet\s+[—-]/i.test((row.account_name ?? row.ledger_name ?? "").trim());
}

export function isHyperliquid(row: { account_id?: string | null; account_name?: string | null; institution?: string | null; ledger_name?: string | null; nickname?: string | null; source?: string | null }) {
  if (isEvmWallet(row)) return false;
  const text = hyperliquidText(row);
  return /hyperliquid/i.test(text) || row.source === "hyperliquid" || (row.account_id ?? "").startsWith("hyperliquid:");
}

export function isSpamHolding(row: HoldingLike) {
  return SPAM.has(row.asset.toUpperCase()) && isHyperliquid(row);
}

function canonical(rows: { account_id: string | null; source?: string | null }[]) {
  return rows.some((row) => row.source === "hyperliquid" || (row.account_id ?? "").startsWith("hyperliquid:"));
}

function pricedValue(rows: HoldingLike[]) {
  return rows.reduce((sum, row) => sum + ((row.price ?? 0) > 0 || row.value > 0 ? Math.max(row.value, 0) : 0), 0);
}

type Group = { ids: Set<string>; keys: Set<string> };

function groupsOf(rows: { account_id: string | null; text: string }[]) {
  const groups: Group[] = [];
  for (const row of rows) {
    if (!row.account_id) continue;
    const keys = hyperliquidKeys(row.text);
    if (keys.length === 0) continue;
    const hit = groups.filter((group) => keys.some((key) => group.keys.has(key)));
    const group = hit[0] ?? { ids: new Set<string>(), keys: new Set<string>() };
    if (!hit[0]) groups.push(group);
    for (const extra of hit.slice(1)) {
      for (const id of extra.ids) group.ids.add(id);
      for (const key of extra.keys) group.keys.add(key);
      groups.splice(groups.indexOf(extra), 1);
    }
    group.ids.add(row.account_id);
    for (const key of keys) group.keys.add(key);
  }
  return groups;
}

function spotOrPerp(asset: string) {
  const upper = asset.toUpperCase();
  return upper !== "HL-VAULTS" && !upper.endsWith("-STAKED");
}

/**
 * Wallet rows to drop. A Hyperliquid wallet copy loses a spot or perp row when the
 * canonical account for that address already holds the same asset. EVM wallet rows stay.
 */
export function duplicateHyperliquidRows(holdings: HoldingLike[]) {
  const byId = new Map<string, HoldingLike[]>();
  const rows = holdings.flatMap((row) => {
    if (!isHyperliquid(row) || !row.account_id) return [];
    byId.set(row.account_id, [...(byId.get(row.account_id) ?? []), row]);
    return [{ account_id: row.account_id, text: hyperliquidText(row) }];
  });
  const dropped = new Set<HoldingLike>();
  for (const group of groupsOf(rows)) {
    if (group.ids.size < 2) continue;
    const ranked = [...group.ids].sort((a, b) => {
      const left = byId.get(a) ?? [];
      const right = byId.get(b) ?? [];
      return Number(canonical(right)) - Number(canonical(left)) || pricedValue(right) - pricedValue(left) || a.localeCompare(b);
    });
    const kept = byId.get(ranked[0]) ?? [];
    if (!canonical(kept)) continue;
    const assets = new Set(kept.filter((row) => spotOrPerp(row.asset)).map((row) => normalizeHyperliquidAsset(row.asset).toUpperCase()));
    for (const id of ranked.slice(1)) {
      for (const row of byId.get(id) ?? []) {
        if (spotOrPerp(row.asset) && assets.has(normalizeHyperliquidAsset(row.asset).toUpperCase())) dropped.add(row);
      }
    }
  }
  return dropped;
}

/** Account ids whose Hyperliquid wallet copy has no holding left after the duplicate rows are dropped. */
export function duplicateHyperliquidAccounts(holdings: HoldingLike[]) {
  const dropped = duplicateHyperliquidRows(holdings);
  const kept = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of holdings) {
    if (!isHyperliquid(row) || !row.account_id || canonical([row])) continue;
    seen.add(row.account_id);
    if (!dropped.has(row) && !isSpamHolding(row)) kept.set(row.account_id, (kept.get(row.account_id) ?? 0) + 1);
  }
  return new Set([...seen].filter((id) => !kept.get(id) && holdings.some((row) => row.account_id === id && dropped.has(row))));
}

function canonicalAccount(account: { account_id: string; source?: string | null }) {
  return account.source === "hyperliquid" || account.account_id.startsWith("hyperliquid:");
}

function valued(balance: number | null | undefined) {
  return balance != null && balance > 0;
}

/**
 * For each Hyperliquid address, the account whose balance counts.
 * A valued canonical balance wins. Otherwise the wallet copy counts, so a date
 * is never left with neither balance. EVM wallets are not part of this choice.
 */
export function countedHyperliquidAccountIds(
  accounts: (AccountLike & { balance?: number | null })[],
  balanceOf: (accountId: string) => number | null = (id) => accounts.find((account) => account.account_id === id)?.balance ?? null,
) {
  const rows = accounts.filter(isHyperliquid).map((account) => ({
    account_id: account.account_id,
    text: hyperliquidTextFor(account),
    source: account.source,
  }));
  const counted = new Set<string>();
  const grouped = new Set<string>();
  for (const group of groupsOf(rows)) {
    for (const id of group.ids) grouped.add(id);
    if (group.ids.size < 2) {
      counted.add([...group.ids][0]);
      continue;
    }
    const members = [...group.ids];
    const canonicalIds = members.filter((id) => canonicalAccount(rows.find((row) => row.account_id === id)!));
    const copyIds = members.filter((id) => !canonicalIds.includes(id));
    const valuedCanonical = canonicalIds.find((id) => valued(balanceOf(id)));
    const valuedCopy = copyIds.find((id) => valued(balanceOf(id)));
    const presentCanonical = canonicalIds.find((id) => balanceOf(id) != null);
    const presentCopy = copyIds.find((id) => balanceOf(id) != null);
    const pick = valuedCanonical ?? valuedCopy ?? presentCanonical ?? presentCopy ?? canonicalIds[0] ?? copyIds[0];
    if (pick) counted.add(pick);
  }
  for (const row of rows) if (!grouped.has(row.account_id)) counted.add(row.account_id);
  return counted;
}

/** Hyperliquid copies whose balance should not be added, given the balances passed in. */
export function uncountedHyperliquidAccountIds(
  accounts: (AccountLike & { balance?: number | null })[],
  balanceOf?: (accountId: string) => number | null,
) {
  const counted = countedHyperliquidAccountIds(accounts, balanceOf);
  return new Set(accounts.filter((account) => isHyperliquid(account) && !counted.has(account.account_id)).map((account) => account.account_id));
}

export function hiddenHyperliquidAccountIds(accounts: AccountLike[], holdings: HoldingLike[] = []) {
  if (holdings.length) return duplicateHyperliquidAccounts(holdings);
  const rows = accounts.filter(isHyperliquid).map((account) => ({
    account_id: account.account_id,
    text: hyperliquidText(account),
    source: account.source,
  }));
  const hidden = new Set<string>();
  for (const group of groupsOf(rows)) {
    if (group.ids.size < 2) continue;
    const ranked = [...group.ids].sort((a, b) => {
      const left = rows.filter((row) => row.account_id === a);
      const right = rows.filter((row) => row.account_id === b);
      return Number(canonical(right)) - Number(canonical(left)) || a.localeCompare(b);
    });
    if (!canonical(rows.filter((row) => row.account_id === ranked[0]))) continue;
    for (const id of ranked.slice(1)) hidden.add(id);
  }
  return hidden;
}

export function visibleHoldings<T extends HoldingLike>(holdings: T[]) {
  const dropped = duplicateHyperliquidRows(holdings);
  return holdings
    .filter((row) => !isSpamHolding(row) && !dropped.has(row))
    .map((row) => (isHyperliquid(row) ? { ...row, asset: normalizeHyperliquidAsset(row.asset) } : row));
}
