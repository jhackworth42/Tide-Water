import { sql } from "./db";
import { notFound } from "./errors";
import { round2 } from "./settings";

export type BalanceOverride = {
  account_id: string;
  balance: number;
  as_of: string;
  note: string | null;
};

export async function listOverrides() {
  return sql<BalanceOverride>(
    "select account_id, balance, as_of::text as as_of, note from balance_overrides",
  );
}

/** A Plaid balance dated after the override replaces it. */
export async function newerPlaidDates() {
  const rows = await sql<{ account_id: string; balance_date: string }>(
    `select h.account_id, max(h.balance_date)::text as balance_date
     from balance_history h
     join balance_overrides o on o.account_id = h.account_id
     where h.balance_date > o.as_of and h.source = 'plaid'
     group by h.account_id`,
  );
  return new Map(rows.map((row) => [row.account_id, row.balance_date]));
}

export function overrideWins(override: BalanceOverride, newerPlaid: string | undefined, on: string) {
  return override.as_of <= on && !(newerPlaid && newerPlaid <= on);
}

export async function setBalanceOverride(accountId: string, input: { balance: number; as_of: string; note?: string | null }) {
  const [account] = await sql<{ account_id: string }>("select account_id from accounts where account_id = $1", [accountId]);
  if (!account) throw notFound("Account");
  await sql(
    `insert into balance_overrides (account_id, balance, as_of, note)
     values ($1, $2, $3, $4)
     on conflict (account_id) do update set balance = excluded.balance, as_of = excluded.as_of, note = excluded.note`,
    [accountId, round2(input.balance), input.as_of, input.note ?? null],
  );
  const [row] = await sql<BalanceOverride>(
    "select account_id, balance, as_of::text as as_of, note from balance_overrides where account_id = $1",
    [accountId],
  );
  return row;
}
