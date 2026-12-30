import { listAccounts, setBalance } from "./accounts";
import { closeOn, historicalCloses } from "./prices";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, round2, stableHash } from "./settings";
import { syncBatch } from "./sync";

/** Save one symbol and share count for an account that has no holdings feed. Prices it from the existing close history. */
export async function saveManualHolding(accountId: string, input: { asset: string; quantity: number }) {
  const asset = input.asset.trim().toUpperCase();
  if (!/^[A-Z0-9.]{1,12}$/.test(asset)) throw badRequest("Use a ticker such as VTI");
  if (!(input.quantity > 0)) throw badRequest("Shares must be more than zero");
  const account = (await listAccounts()).find((a) => a.account_id === accountId);
  if (!account) throw notFound("Account");
  if (account.kind !== "investment" && account.kind !== "crypto") throw badRequest("Holdings belong on an investment or crypto account");

  const today = await getToday();
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 86_400_000).toISOString().slice(0, 10);
  const crypto = account.kind === "crypto";
  const { closes, cash } = await historicalCloses(asset, from, today, { crypto });
  const price = cash ? 1 : closeOn(closes, today)?.close ?? null;
  if (price == null || !(price > 0)) throw badRequest(`No price for ${asset}`);

  const existing = await sql<{ asset: string; asset_name: string | null; quantity: number | null; price: number | null; value_usd: number | null; cost_basis_usd: number | null }>(
    `select asset, asset_name, quantity, price, value_usd, cost_basis_usd from positions_snapshots
     where account_id = $1 and snapshot_date = (select max(snapshot_date) from positions_snapshots where account_id = $1)`,
    [accountId],
  );
  const kept = existing.filter((row) => row.asset.toUpperCase() !== asset);
  const value = round2(input.quantity * price);
  await syncBatch({
    source: "manual",
    positions: [
      ...kept.map((row) => ({
        snapshot_key: stableHash("manual", accountId, today, row.asset),
        snapshot_date: today,
        account_id: accountId,
        account_name: account.name,
        institution: account.institution,
        asset: row.asset,
        asset_name: row.asset_name,
        quantity: row.quantity,
        price: row.price,
        value_usd: row.value_usd,
        cost_basis_usd: row.cost_basis_usd,
      })),
      {
        snapshot_key: stableHash("manual", accountId, today, asset),
        snapshot_date: today,
        account_id: accountId,
        account_name: account.name,
        institution: account.institution,
        asset,
        asset_name: asset,
        quantity: input.quantity,
        price,
        value_usd: value,
        cost_basis_usd: null,
      },
    ],
  });
  const after = (await listAccounts()).find((a) => a.account_id === accountId);
  if (after && after.balance_source === "positions" && account.balance_source !== "positions") {
    await setBalance(sql, accountId, today, account.balance, account.balance_source ?? "manual");
  }
  return { account_id: accountId, asset, quantity: input.quantity, price, value };
}
