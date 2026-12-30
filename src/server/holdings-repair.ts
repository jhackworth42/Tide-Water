import { sql } from "./db";
import { listWallets, syncWallet } from "./wallets";

const tried = new Map<string, number>();

/** A wallet with a balance and no positions is read again, so newly counted tokens show up. */
export async function repairEmptyWallets() {
  const wallets = await listWallets();
  for (const wallet of wallets.items) {
    if (!wallet.account_id || !(wallet.value && wallet.value > 1)) continue;
    const [{ n }] = await sql<{ n: number }>("select count(*)::int as n from positions_snapshots where account_id = $1", [wallet.account_id]);
    if (n > 0) continue;
    const last = tried.get(wallet.id) ?? 0;
    if (Date.now() - last < 10 * 60_000) continue;
    tried.set(wallet.id, Date.now());
    try { await syncWallet(wallet.id); } catch { /* The account stays balance-only until the next sync. */ }
  }
}
