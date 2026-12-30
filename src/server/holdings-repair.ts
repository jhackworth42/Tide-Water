import { sql } from "./db";
import { listAccounts } from "./accounts";
import { listWallets, syncWallet } from "./wallets";

const tried = new Map<string, number>();
let booted = false;

const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function namesAddress(text: string, address: string) {
  const hay = text.toLowerCase();
  const full = address.toLowerCase();
  return hay.includes(full) || hay.includes(shortAddress(full).toLowerCase()) || hay.includes(shortAddress(full).replace("…", "...").toLowerCase());
}

/** Read wallets that still have no positions, and once after startup read EVM wallets so new tokens are counted. */
export async function repairEmptyWallets() {
  const wallets = await listWallets();
  const accounts = await listAccounts({ include_inactive: true });
  const startup = !booted;
  booted = true;
  for (const wallet of wallets.items) {
    if (!wallet.enabled) continue;
    const [{ n }] = wallet.account_id
      ? await sql<{ n: number }>("select count(*)::int as n from positions_snapshots where account_id = $1", [wallet.account_id])
      : [{ n: 0 }];
    const shadow = accounts.some((account) => account.account_id !== wallet.id && account.balance > 1 && namesAddress(`${account.name} ${account.account_name ?? ""}`, wallet.address));
    const needs = n === 0 || (startup && wallet.kind === "evm" && shadow);
    if (!needs) continue;
    const last = tried.get(wallet.id) ?? 0;
    if (!startup && Date.now() - last < 10 * 60_000) continue;
    tried.set(wallet.id, Date.now());
    try { await syncWallet(wallet.id); } catch { /* The account stays balance-only until the next sync. */ }
  }
  await retireShadowAccounts();
}

/** A manual balance-only row for the same address stops counting once the wallet has positions. */
export async function retireShadowAccounts() {
  const wallets = await listWallets();
  const accounts = await listAccounts({ include_inactive: true });
  for (const wallet of wallets.items) {
    if (!wallet.account_id) continue;
    const [{ n }] = await sql<{ n: number }>(
      "select count(*)::int as n from positions_snapshots where account_id = $1 and coalesce(value_usd, 0) > 0",
      [wallet.account_id],
    );
    if (n === 0) continue;
    for (const account of accounts) {
      if (account.account_id === wallet.id || !account.active) continue;
      if (!namesAddress(`${account.name} ${account.account_name ?? ""} ${account.nickname ?? ""}`, wallet.address)) continue;
      await sql("update accounts set active = false where account_id = $1", [account.account_id]);
    }
  }
}
