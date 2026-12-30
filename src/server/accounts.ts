import { addDays, nextDayOfMonth } from "@/lib/dates";
import { listOverrides, newerPlaidDates, overrideWins } from "./balance-overrides";
import { sql, withTx, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { isHyperliquid, uncountedHyperliquidAccountIds } from "./holdings-view";
import { getToday, newId, round2 } from "./settings";

export const KINDS = ["cash", "credit", "investment", "crypto", "loan", "property"] as const;
export type Kind = (typeof KINDS)[number];
export const isLiability = (kind: Kind) => kind === "credit" || kind === "loan";

export type Account = {
  account_id: string;
  institution: string | null;
  account_name: string | null;
  account_type: string | null;
  last4: string | null;
  source: string | null;
  active: boolean;
  name: string;
  kind: Kind;
  nickname: string | null;
  /** Positive for what the account holds; for credit and loan accounts, the amount owed. */
  balance: number;
  balance_date: string | null;
  balance_source: string | null;
  /** Contribution to net worth: negative for liabilities. */
  net_value: number;
  /** Effect on net worth over 30 days: paying down a loan is positive. */
  change_30d: number;
  credit_limit: number | null;
  utilization: number | null;
  apr: number | null;
  annual_fee: number | null;
  statement_balance: number | null;
  minimum_payment: number | null;
  statement_day: number | null;
  due_day: number | null;
  /** Issuer due date when a liabilities feed stored one. */
  next_payment_due_date: string | null;
  next_statement_date: string | null;
  next_due_date: string | null;
  /** True when next_due_date was projected from due_day. */
  due_date_estimated: boolean;
  include_in_net_worth: boolean;
  notes: string | null;
};

/** Best guess at the app's account group from a ledger `account_type` such as "Roth IRA". */
export function kindFromType(type: string | null | undefined, name?: string | null): Kind {
  const s = `${type ?? ""} ${name ?? ""}`.toLowerCase();
  if (/credit/.test(s) && !/credit union/.test(s)) return "credit";
  if (/loan|mortgage|heloc|liabilit/.test(s)) return "loan";
  if (/crypto|wallet|bitcoin|ethereum|onchain|defi|exchange|coinbase|kraken/.test(s)) return "crypto";
  if (/broker|invest|ira\b|401|403|457|roth|hsa|529|retire|pension|stock|trust|margin/.test(s)) return "investment";
  if (/check|saving|cash|money market|deposit|\bcd\b|bank/.test(s)) return "cash";
  if (/property|real estate|vehicle|house/.test(s)) return "property";
  return "investment";
}

const SELECT = `
  select a.account_id, a.institution, a.account_name, a.account_type, a.last4, a.source,
    coalesce(a.active, true) as active,
    p.kind, p.nickname, p.credit_limit, p.apr, p.annual_fee, p.statement_balance, p.minimum_payment,
    p.statement_day, p.due_day, p.next_payment_due_date, coalesce(p.include_in_net_worth, true) as include_in_net_worth, p.notes,
    b.balance, b.balance_date, b.source as balance_source, prev.balance as prev_balance
  from accounts a
  left join account_profiles p on p.account_id = a.account_id
  left join lateral (select balance, balance_date, source from balance_history h
    where h.account_id = a.account_id order by balance_date desc limit 1) b on true
  left join lateral (select balance from balance_history h
    where h.account_id = a.account_id and h.balance_date <= $1 order by balance_date desc limit 1) prev on true`;

type Row = Omit<Account, "name" | "net_value" | "change_30d" | "utilization" | "kind" | "balance"> & {
  kind: Kind | null;
  balance: number | null;
  prev_balance: number | null;
};

function shape({ prev_balance, ...r }: Row, today: string): Account {
  const kind = r.kind ?? kindFromType(r.account_type, r.account_name);
  const balance = r.balance ?? 0;
  const sign = isLiability(kind) ? -1 : 1;
  return {
    ...r,
    kind,
    balance,
    name: r.nickname || r.account_name || r.institution || r.account_id,
    net_value: sign * balance,
    change_30d: prev_balance == null ? 0 : round2(sign * (balance - prev_balance)),
    utilization: kind === "credit" && r.credit_limit ? balance / r.credit_limit : null,
    next_statement_date: r.statement_day ? nextDayOfMonth(today, r.statement_day) : null,
    next_due_date: r.next_payment_due_date && r.next_payment_due_date >= today
      ? r.next_payment_due_date
      : r.due_day ? nextDayOfMonth(today, r.due_day) : null,
    due_date_estimated: !(r.next_payment_due_date && r.next_payment_due_date >= today) && r.due_day != null,
  };
}

async function withWalletAddresses<T extends { account_id: string }>(accounts: T[]) {
  const wallets = await sql<{ id: string; address: string; kind: string }>("select id, address, kind from wallets");
  const byId = new Map(wallets.filter((wallet) => wallet.kind === "hyperliquid").map((wallet) => [wallet.id, wallet.address]));
  return accounts.map((account) => ({ ...account, wallet_address: byId.get(account.account_id) ?? null }));
}

/** The wallet copy of a Hyperliquid address is not in net worth while the canonical balance is the one that counts. */
async function reconcileHyperliquid<T extends Account>(accounts: T[]) {
  const tagged = await withWalletAddresses(accounts);
  const skipped = uncountedHyperliquidAccountIds(tagged);
  const changed = tagged.filter((account) => isHyperliquid(account) && !account.account_id.startsWith("hyperliquid:") && account.source !== "hyperliquid" && account.include_in_net_worth === skipped.has(account.account_id));
  for (const account of changed) {
    await sql("update account_profiles set include_in_net_worth = $2 where account_id = $1", [account.account_id, !skipped.has(account.account_id)]);
  }
  return tagged.map((account) => (
    isHyperliquid(account) && account.source !== "hyperliquid" && !account.account_id.startsWith("hyperliquid:")
      ? { ...account, include_in_net_worth: !skipped.has(account.account_id) }
      : account
  ));
}

export async function listAccounts(opts: { kind?: Kind; include_inactive?: boolean; since?: string } = {}): Promise<Account[]> {
  const today = await getToday();
  const rows = await sql<Row>(`${SELECT} order by a.institution nulls last, a.account_name`, [opts.since ?? addDays(today, -30)]);
  const overrides = new Map((await listOverrides()).map((row) => [row.account_id, row]));
  const newer = await newerPlaidDates();
  for (const row of rows) {
    const override = overrides.get(row.account_id);
    if (override && overrideWins(override, newer.get(row.account_id), today)) {
      row.balance = override.balance;
      row.balance_date = override.as_of;
      row.balance_source = "override";
    }
  }
  const reconciled = await reconcileHyperliquid(rows.map((r) => shape(r, today)));
  return reconciled
    .filter((a) => (opts.include_inactive || a.active) && (!opts.kind || a.kind === opts.kind))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.balance - a.balance);
}

export async function getAccount(id: string) {
  const account = (await listAccounts({ include_inactive: true })).find((item) => item.account_id === id);
  if (!account) throw notFound("Account");
  const history = await sql<{ date: string; balance: number }>(
    "select balance_date as date, balance from balance_history where account_id = $1 order by balance_date",
    [id],
  );
  if (account.balance_source === "override" && account.balance_date) {
    const last = history.at(-1);
    if (!last || last.date < account.balance_date) history.push({ date: account.balance_date, balance: account.balance });
    else if (last.date === account.balance_date) last.balance = account.balance;
  }
  return { ...account, history };
}

const LEDGER_FIELDS = ["institution", "account_name", "account_type", "last4", "active"] as const;
export const PROFILE_FIELDS = [
  "kind", "nickname", "credit_limit", "apr", "annual_fee", "statement_balance", "minimum_payment",
  "statement_day", "due_day", "next_payment_due_date", "include_in_net_worth", "notes",
] as const;

export type AccountInput = Partial<
  Pick<Account, (typeof LEDGER_FIELDS)[number] | (typeof PROFILE_FIELDS)[number]> & { balance: number }
>;

async function patchRow(
  q: Query, table: string, key: string, id: string, fields: readonly string[], input: Record<string, unknown>,
) {
  const set = fields.filter((f) => input[f] !== undefined);
  if (set.length === 0) return;
  await q(
    `update ${table} set ${set.map((f, i) => `${f} = $${i + 2}`).join(", ")} where ${key} = $1`,
    [id, ...set.map((f) => input[f])],
  );
}

/** Adds the app-side profile for an account that has none, then applies any profile fields given. */
export async function saveProfile(
  q: Query,
  account: { account_id: string; account_type?: string | null; account_name?: string | null },
  input: Record<string, unknown> = {},
) {
  await q("insert into account_profiles (account_id, kind) values ($1, $2) on conflict do nothing", [
    account.account_id, input.kind ?? kindFromType(account.account_type, account.account_name),
  ]);
  await patchRow(q, "account_profiles", "account_id", account.account_id, PROFILE_FIELDS, input);
}

export async function setBalance(q: Query, id: string, date: string, balance: number, source: string) {
  await q(
    `insert into balance_history (account_id, balance_date, balance, source) values ($1, $2, $3, $4)
     on conflict (account_id, balance_date) do update set balance = excluded.balance, source = excluded.source`,
    [id, date, balance, source],
  );
}

export async function createAccount(input: AccountInput & { account_id?: string }) {
  const id = input.account_id ?? newId("acct");
  const today = await getToday();
  await withTx(async (q) => {
    const added = await q(
      `insert into accounts (account_id, institution, account_name, account_type, last4, source, active)
       values ($1, $2, $3, $4, $5, 'manual', $6) on conflict do nothing returning account_id`,
      [id, input.institution ?? null, input.account_name ?? null, input.account_type ?? input.kind ?? null,
        input.last4 ?? null, input.active ?? true],
    );
    if (added.length === 0) throw badRequest(`An account with account_id "${id}" already exists`);
    await saveProfile(q, { account_id: id, account_type: input.account_type, account_name: input.account_name }, input);
    if (input.balance !== undefined) await setBalance(q, id, today, input.balance, "manual");
  });
  return getAccount(id);
}

export async function updateAccount(id: string, input: AccountInput) {
  const current = await getAccount(id);
  const today = await getToday();
  await withTx(async (q) => {
    await patchRow(q, "accounts", "account_id", id, LEDGER_FIELDS, input);
    await saveProfile(q, current, input);
    if (input.balance !== undefined) await setBalance(q, id, today, input.balance, "manual");
  });
  return getAccount(id);
}

export async function deleteAccount(id: string) {
  await getAccount(id);
  await withTx((q) => deleteAccounts(q, [id]));
  return { deleted: id };
}

/** Removes accounts with everything recorded against them. */
export async function deleteAccounts(q: Query, ids: string[]) {
  // A tracked wallet shares its account's id. It goes first: this waits for a sync that is
  // saving, so the rows that sync adds are deleted too.
  await q("delete from wallets where id = any($1::text[])", [ids]);
  for (const table of [
    "transactions", "balance_history", "balance_overrides", "positions_snapshots", "trades", "cash_flows", "card_credits",
    "category_rules", "accounts",
  ]) {
    await q(`delete from ${table} where account_id = any($1::varchar[])`, [ids]);
  }
  await q("update recurring_items set account_id = null where account_id = any($1::varchar[])", [ids]);
}
