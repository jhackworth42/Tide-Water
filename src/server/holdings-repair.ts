import { listAccounts } from "./accounts";
import { sql } from "./db";
import { getToday } from "./settings";
import { listWallets, syncWallet } from "./wallets";

const tried = new Map<string, number>();
let booted = false;

/**
 * A balance-only row is retired only when its account_id is recorded as the manual
 * shadow of one wallet. A shared address is not enough: the Hyperliquid account and
 * the EVM wallet can share an address with the excluded copy.
 */
export function shadowToRetire(account: { account_id: string; source: string | null; active: boolean }, shadowId: string | null) {
  if (!shadowId || account.account_id !== shadowId || !account.active) return false;
  return account.source === "manual" || account.source === "balance_only";
}

/** Put back wallet and Hyperliquid accounts that the address match switched off. */
export async function restoreRetiredAccounts() {
  const today = await getToday();
  await sql(
    `update accounts set active = true
     where active = false
       and (
         account_id in (select id from wallets)
         or source in ('wallet', 'hyperliquid')
         or account_id like 'hyperliquid:%'
       )`,
  );
  const accounts = await listAccounts({ include_inactive: true });
  for (const account of accounts) {
    if (!account.active || account.balance > 1) continue;
    const wallet = account.account_id.startsWith("hyperliquid:") || account.source === "wallet" || account.source === "hyperliquid";
    if (!wallet) continue;
    const [prior] = await sql<{ balance: number; balance_date: string }>(
      `select balance, balance_date::text as balance_date from balance_history
       where account_id = $1 and balance_date < $2 and balance > 1
       order by balance_date desc limit 1`,
      [account.account_id, today],
    );
    if (!prior) continue;
    await sql(
      `insert into balance_history (account_id, balance_date, balance, source)
       values ($1, $2, $3, 'stale')
       on conflict (account_id, balance_date) do update set balance = excluded.balance, source = 'stale'`,
      [account.account_id, today, prior.balance],
    );
  }
}

/** Read wallets that still have no positions, and once after startup read EVM wallets that have no positions yet. */
export async function repairEmptyWallets() {
  await restoreRetiredAccounts();
  const wallets = await listWallets();
  const startup = !booted;
  booted = true;
  for (const wallet of wallets.items) {
    if (!wallet.enabled) continue;
    const [{ n }] = wallet.account_id
      ? await sql<{ n: number }>("select count(*)::int as n from positions_snapshots where account_id = $1", [wallet.account_id])
      : [{ n: 0 }];
    if (n > 0 && !(startup && wallet.kind === "evm" && n === 0)) continue;
    if (n > 0) continue;
    const last = tried.get(wallet.id) ?? 0;
    if (!startup && Date.now() - last < 10 * 60_000) continue;
    tried.set(wallet.id, Date.now());
    try { await syncWallet(wallet.id); } catch { /* The account stays balance-only until the next sync. */ }
  }
  await retireShadowAccounts();
}

/** Retire only the manual balance-only account whose id was recorded for this wallet. */
export async function retireShadowAccounts() {
  const wallets = await listWallets();
  const accounts = await listAccounts({ include_inactive: true });
  const shadows = await sql<{ wallet_id: string; account_id: string }>(
    "select wallet_id, account_id from wallet_shadows",
  ).catch(() => [] as { wallet_id: string; account_id: string }[]);
  const byWallet = new Map(shadows.map((row) => [row.wallet_id, row.account_id]));
  for (const wallet of wallets.items) {
    if (!wallet.account_id) continue;
    const [{ n }] = await sql<{ n: number }>(
      "select count(*)::int as n from positions_snapshots where account_id = $1 and coalesce(value_usd, 0) > 0",
      [wallet.account_id],
    );
    if (n === 0) continue;
    const shadowId = byWallet.get(wallet.id) ?? null;
    for (const account of accounts) {
      if (!shadowToRetire(account, shadowId)) continue;
      await sql("update accounts set active = false where account_id = $1 and account_id = $2", [account.account_id, shadowId]);
    }
  }
}
