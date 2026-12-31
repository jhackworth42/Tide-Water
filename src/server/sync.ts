import { PROFILE_FIELDS, saveProfile, setBalance } from "./accounts";
import { guesser } from "./autocat";
import { createCategory, listCategories } from "./categories";
import { insertRows, sql, withTx, type Query } from "./db";
import { linkRecurring, syncDetected } from "./recurring";
import { dedupeHyperliquidTrades } from "./trade-dedupe";
import { normalizeAccount, normalizePosition, normalizeTrade, type Row as InvestRow } from "./investment-rows";
import { listRules, ruleEngine } from "./rules";
import { getToday, newId, stableHash } from "./settings";

/**
 * Bulk upserts that behave like `upsert` in the ledger's db.py: rows are keyed on the
 * table's primary key, duplicate keys in one batch collapse to the last, trades and
 * cash flows already stored stay untouched, and accounts and position snapshots refresh.
 *
 * One difference: when a refreshed row leaves a column out entirely, the stored value
 * stays. Send null to clear it. db.py always sends every column, so it sees no change.
 */
export const LEDGER = {
  accounts: {
    key: "account_id",
    mutable: true,
    columns: ["account_id", "institution", "account_name", "account_type", "last4", "source", "active"],
    keyParts: [],
  },
  trades: {
    key: "trade_key",
    mutable: false,
    columns: [
      "trade_key", "source", "account_id", "institution", "account_name", "trade_date", "trade_ts_utc", "asset",
      "asset_name", "asset_class", "side", "quantity", "price", "notional_usd", "fee", "fee_asset", "order_id",
      "tx_hash", "raw_type", "is_cash_sweep", "ingested_at",
    ],
    keyParts: [
      "source", "account_id", "trade_date", "trade_ts_utc", "asset", "side", "quantity", "price", "notional_usd",
      "order_id", "tx_hash",
    ],
  },
  cash_flows: {
    key: "flow_key",
    mutable: false,
    columns: [
      "flow_key", "source", "account_id", "institution", "account_name", "flow_date", "flow_ts_utc", "flow_type",
      "asset", "amount", "currency", "notes", "ingested_at",
    ],
    keyParts: ["source", "account_id", "flow_date", "flow_ts_utc", "flow_type", "asset", "amount", "notes"],
  },
  positions_snapshots: {
    key: "snapshot_key",
    mutable: true,
    columns: [
      "snapshot_key", "snapshot_date", "source", "account_id", "institution", "account_name", "asset", "asset_name",
      "quantity", "price", "value_usd", "cost_basis_usd", "ingested_at",
    ],
    keyParts: ["source", "account_id", "snapshot_date", "asset"],
  },
} as const;
export type LedgerTable = keyof typeof LEDGER;
type Row = Record<string, unknown>;

export type SyncCounts = {
  rows_read: number;
  rows_inserted: number;
  rows_updated: number;
  /** Rows dropped because a later row in the same request had the same key. */
  duplicates_collapsed: number;
};
const none = (): SyncCounts => ({ rows_read: 0, rows_inserted: 0, rows_updated: 0, duplicates_collapsed: 0 });

export const nowUtc = () => new Date().toISOString().replace("T", " ").replace("Z", "");

function keyed(rows: Row[], key: string, parts: readonly string[], source: string) {
  const byKey = new Map<string, Row>();
  for (const r of rows) {
    const row: Row = { ...r };
    row[key] ??= stableHash(...parts.map((p) => (p === "source" ? (row.source ?? source) : row[p])));
    // Re-inserting moves the row to the end, which is what pandas' keep="last" does.
    byKey.delete(row[key] as string);
    byKey.set(row[key] as string, row);
  }
  return [...byKey.values()];
}

/** Adds an `accounts` row for any account the incoming rows mention and nobody has described yet. */
async function ensureAccounts(q: Query, rows: Row[], source: string) {
  const seen = new Map<string, Row>();
  for (const r of rows) if (r.account_id) seen.set(r.account_id as string, r);
  if (seen.size === 0) return;
  const added = await q<{ account_id: string; account_type: string | null; account_name: string | null }>(
    `insert into accounts (account_id, institution, account_name, account_type, source, active)
     select account_id, institution, account_name, account_type, source, true
     from jsonb_populate_recordset(null::accounts, $1::jsonb) on conflict do nothing
     returning account_id, account_type, account_name`,
    [JSON.stringify([...seen.values()].map((r) => ({
      account_id: r.account_id, institution: r.institution, account_name: r.account_name,
      account_type: r.account_type, source: r.source ?? source,
    })))],
  );
  for (const a of added) await saveProfile(q, a);
  // An account created earlier without a type picks up the type this batch now knows.
  for (const r of seen.values()) {
    if (!r.account_type) continue;
    await q(
      "update accounts set account_type = $2 where account_id = $1 and (account_type is null or account_type = '')",
      [r.account_id, r.account_type],
    );
  }
}

async function upsertLedger(q: Query, table: LedgerTable, input: Row[], source: string, update?: boolean): Promise<SyncCounts> {
  if (input.length === 0) return none();
  const { key, columns, keyParts, mutable } = LEDGER[table];
  const refresh = update ?? mutable;
  let rows = keyed(input, key, keyParts, source);
  if (table !== "accounts") {
    const at = nowUtc();
    rows = rows.map((r) => ({ ...r, ingested_at: at }));
    await ensureAccounts(q, rows, source);
  }
  const existing = new Map(
    (await q(`select * from ${table} where ${key} = any($1::varchar[])`, [rows.map((r) => r[key])])).map((r) => [r[key], r]),
  );
  let inserted: number;
  if (refresh) {
    const known = (r: Row) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
    await insertRows(
      q, table, columns, rows.map((r) => ({ source, ...existing.get(r[key]), ...known(r) })),
      `on conflict (${key}) do update set ${columns.filter((c) => c !== key).map((c) => `${c} = excluded.${c}`).join(", ")}`,
    );
    inserted = rows.length - existing.size;
  } else {
    inserted = await insertRows(
      q, table, columns, rows.map((r) => ({ ...r, source: r.source ?? source })), `on conflict (${key}) do nothing`,
    );
  }
  return {
    rows_read: rows.length,
    rows_inserted: inserted,
    rows_updated: refresh ? existing.size : 0,
    duplicates_collapsed: input.length - rows.length,
  };
}

async function syncAccounts(q: Query, rows: Row[], source: string, update?: boolean) {
  const counts = await upsertLedger(q, "accounts", rows, source, update);
  const today = await getToday(q);
  for (const r of rows) {
    const profile = Object.fromEntries(PROFILE_FIELDS.filter((f) => r[f] !== undefined).map((f) => [f, r[f]]));
    await saveProfile(q, r as { account_id: string; account_type?: string | null; account_name?: string | null }, profile);
    if (typeof r.balance === "number") {
      await setBalance(q, r.account_id as string, (r.balance_date as string) ?? today, r.balance, (r.source as string) ?? source);
    }
  }
  return counts;
}

async function syncPositions(q: Query, rows: Row[], source: string, update?: boolean) {
  const counts = await upsertLedger(q, "positions_snapshots", rows, source, update);
  // An account that only ever sends positions still needs a balance for net worth.
  // A balance recorded any other way wins, since it may include cash not listed here.
  await q(
    `insert into balance_history (account_id, balance_date, balance, source)
     select p.account_id, p.snapshot_date, coalesce(sum(p.value_usd), 0), 'positions' from positions_snapshots p
     where p.account_id = any($1::varchar[]) and p.snapshot_date = any($2::date[]) group by 1, 2
     on conflict (account_id, balance_date) do update set balance = excluded.balance
       where balance_history.source = 'positions'`,
    [
      [...new Set(rows.map((r) => r.account_id).filter(Boolean))],
      [...new Set(rows.map((r) => r.snapshot_date).filter(Boolean))],
    ],
  );
  return counts;
}

async function syncBalances(q: Query, input: Row[], source: string): Promise<SyncCounts> {
  if (input.length === 0) return none();
  const rows = [...new Map(input.map((r) => [`${r.account_id}|${r.balance_date}`, { ...r, source: r.source ?? source }])).values()];
  await ensureAccounts(q, rows, source);
  const keys = JSON.stringify(rows);
  const [{ n }] = await q<{ n: number }>(
    `select count(*) as n from balance_history h join jsonb_populate_recordset(null::balance_history, $1::jsonb) i
     using (account_id, balance_date)`,
    [keys],
  );
  await insertRows(
    q, "balance_history", ["account_id", "balance_date", "balance", "source"], rows,
    "on conflict (account_id, balance_date) do update set balance = excluded.balance, source = excluded.source",
  );
  return {
    rows_read: rows.length, rows_inserted: rows.length - n, rows_updated: n, duplicates_collapsed: input.length - rows.length,
  };
}

type Stored = {
  transaction_id: string; account_id: string; merchant: string; merchant_raw: string | null; amount: number;
  category_id: string | null; category_source: string; status: string;
};

async function syncTransactions(q: Query, input: Row[], source: string, createCategories: boolean) {
  const result = { ...none(), unknown_categories: [] as string[] };
  if (input.length === 0) return result;
  const rows = keyed(input, "transaction_id", ["source", "account_id", "txn_date", "amount", "merchant_raw", "merchant"], source);
  result.rows_read = rows.length;
  result.duplicates_collapsed = input.length - rows.length;
  await ensureAccounts(q, rows, source);

  // A pending charge that posted under a new id keeps its edits: rename the stored row.
  for (const r of rows) {
    if (!r.pending_transaction_id || r.pending_transaction_id === r.transaction_id) continue;
    await q(
      `update transactions set transaction_id = $1 where transaction_id = $2 and status = 'pending'
       and not exists (select 1 from transactions where transaction_id = $1)`,
      [r.transaction_id, r.pending_transaction_id],
    );
  }

  const categories = await listCategories(q);
  const find = (v: string) =>
    categories.find((c) => c.category_id === v || c.name.toLowerCase() === v.toLowerCase())?.category_id;
  const resolve = async (r: Row): Promise<string | null> => {
    const name = ((r.category_id ?? r.category) as string | null | undefined)?.trim();
    if (!name) return null;
    const known = find(name);
    if (known) return known;
    if (!createCategories) {
      if (!result.unknown_categories.includes(name)) result.unknown_categories.push(name);
      return null;
    }
    const made = await createCategory(
      { name, kind: (r.amount as number) > 0 ? "income" : "expense", ...(r.category_group ? { group_name: r.category_group as string } : {}) },
      q,
    );
    categories.push(made);
    return made.category_id;
  };

  const existing = new Map(
    (
      await q<Stored>(
        `select transaction_id, account_id, merchant, merchant_raw, amount, category_id, category_source, status
         from transactions where transaction_id = any($1::varchar[])`,
        [rows.map((r) => r.transaction_id)],
      )
    ).map((r) => [r.transaction_id, r]),
  );
  const [rules, guess] = await Promise.all([listRules(q), guesser(q, rows.map((r) => r.merchant as string))]);
  const run = ruleEngine(rules);

  const fresh: Row[] = [];
  const changed: Row[] = [];
  const resized: string[] = [];
  for (const r of rows) {
    const old = existing.get(r.transaction_id as string);
    const merchant = r.merchant as string;
    const raw = (r.merchant_raw as string | null | undefined) ?? merchant;
    const amount = r.amount as number;
    const given = await resolve(r);
    if (old) {
      // Bank facts refresh. Names, categories, tags and notes someone set here stay.
      const locked = old.category_source === "user" || old.category_source === "rule" || !given;
      if (old.amount !== amount) resized.push(old.transaction_id);
      changed.push({
        transaction_id: old.transaction_id,
        account_id: r.account_id,
        txn_date: r.txn_date,
        amount,
        merchant: old.merchant === old.merchant_raw ? merchant : old.merchant,
        merchant_raw: raw,
        status: r.status ?? old.status,
        currency: r.currency ?? "USD",
        category_id: locked ? old.category_id : given,
        category_source: locked ? old.category_source : "sync",
      });
      continue;
    }
    const o = run({ merchant, merchant_raw: raw, amount, account_id: r.account_id as string });
    const guessed = o.category_id || given ? null : guess(merchant, raw, amount);
    const tags = (r.tags as string[] | undefined) ?? [];
    fresh.push({
      transaction_id: r.transaction_id,
      account_id: r.account_id,
      txn_date: r.txn_date,
      merchant: o.merchant ?? merchant,
      merchant_raw: raw,
      amount,
      currency: r.currency ?? "USD",
      status: r.status ?? "posted",
      category_id: o.category_id ?? given ?? guessed,
      category_source: o.category_id ? "rule" : given ? "sync" : guessed ? "auto" : "none",
      tags: [...tags, ...o.tags.filter((t) => !tags.includes(t))],
      notes: r.notes ?? null,
      reviewed: r.reviewed ?? o.reviewed ?? false,
      excluded: r.excluded ?? o.excluded ?? false,
      source: r.source ?? source,
    });
  }
  const FRESH = [
    "transaction_id", "account_id", "txn_date", "merchant", "merchant_raw", "amount", "currency", "status",
    "category_id", "category_source", "tags", "notes", "reviewed", "excluded", "source",
  ];
  result.rows_inserted = await insertRows(q, "transactions", FRESH, fresh, "on conflict (transaction_id) do nothing");
  if (changed.length > 0) {
    const cols = [
      "account_id", "txn_date", "amount", "merchant", "merchant_raw", "status", "currency", "category_id", "category_source",
    ];
    await q(
      `update transactions t set ${cols.map((c) => `${c} = n.${c}`).join(", ")}, updated_at = now()
       from jsonb_populate_recordset(null::transactions, $1::jsonb) n where t.transaction_id = n.transaction_id`,
      [JSON.stringify(changed)],
    );
    if (resized.length > 0) {
      await q("delete from transaction_splits where transaction_id = any($1::varchar[])", [resized]);
    }
    result.rows_updated = changed.length;
  }
  if (fresh.length > 0) await linkRecurring(q, { transaction_ids: fresh.map((r) => r.transaction_id as string) });
  return result;
}

/** Copies the ledger's own run history. Runs already here are skipped. */
async function syncRuns(q: Query, input: Row[]): Promise<SyncCounts> {
  if (input.length === 0) return none();
  const rows = [...new Map(input.map((r) => [r.run_id, r])).values()];
  const known = new Set(
    (await q<{ run_id: string }>("select run_id from ingest_runs where run_id = any($1::varchar[])", [rows.map((r) => r.run_id)]))
      .map((r) => r.run_id),
  );
  const inserted = await insertRows(
    q, "ingest_runs", ["run_id", "started_at", "source", "rows_read", "rows_inserted", "status", "notes"],
    rows.filter((r) => !known.has(r.run_id as string)),
  );
  return { rows_read: rows.length, rows_inserted: inserted, rows_updated: 0, duplicates_collapsed: input.length - rows.length };
}

export type SyncBatch = {
  source?: string;
  run_id?: string;
  notes?: string;
  update?: boolean;
  create_categories?: boolean;
  accounts?: Row[];
  balances?: Row[];
  transactions?: Row[];
  trades?: Row[];
  cash_flows?: Row[];
  positions?: Row[];
  ingest_runs?: Row[];
};

/** Same shape as `new_run_id` in db.py. */
const newRunId = () => `sync-${nowUtc().slice(0, 19).replace(/[-:]/g, "").replace(" ", "T")}-${newId("x").slice(2, 8)}`;

async function logRun(run: { run_id: string; started_at: string; source: string; read: number; inserted: number; status: string; notes: string }, q: Query = sql) {
  await q(
    `insert into ingest_runs (run_id, started_at, source, rows_read, rows_inserted, status, notes)
     values ($1, $2::timestamp, $3, $4, $5, $6, $7)`,
    [run.run_id, run.started_at, run.source, run.read, run.inserted, run.status, run.notes],
  );
}

/** Extra work that must land, or roll back, together with a batch. */
type SyncHooks = { before?: (q: Query) => Promise<void>; after?: (q: Query) => Promise<void> };

/** Writes every table in one transaction, so a batch lands whole or not at all. */
export async function syncBatch(batch: SyncBatch, hooks: SyncHooks = {}) {
  const source = batch.source ?? "api";
  const run_id = batch.run_id ?? newRunId();
  const started_at = nowUtc();
  const today = await getToday();
  try {
    const saved = await withTx(async (q) => {
      const results: Record<string, SyncCounts & { unknown_categories?: string[] }> = {};
      await hooks.before?.(q);
      const accounts = batch.accounts?.map((row) => normalizeAccount(row));
      const positions = batch.positions?.map((row) => normalizePosition(row as InvestRow, today)).filter((row) => row.asset);
      const trades = batch.trades?.map((row) => normalizeTrade(row as InvestRow, today)).filter((row): row is InvestRow => row != null && Boolean(row.asset));
      if (accounts) results.accounts = await syncAccounts(q, accounts, source, batch.update);
      if (positions) results.positions = await syncPositions(q, positions, source, batch.update);
      if (batch.balances) results.balances = await syncBalances(q, batch.balances, source);
      if (trades) {
        results.trades = await upsertLedger(q, "trades", trades, source, batch.update);
        await dedupeHyperliquidTrades(q);
      }
      if (batch.cash_flows) results.cash_flows = await upsertLedger(q, "cash_flows", batch.cash_flows, source, batch.update);
      if (batch.transactions) {
        results.transactions = await syncTransactions(q, batch.transactions, source, batch.create_categories ?? false);
      }
      if (batch.ingest_runs) results.ingest_runs = await syncRuns(q, batch.ingest_runs);
      await hooks.after?.(q);
      const sum = (f: "rows_read" | "rows_inserted" | "rows_updated") =>
        Object.values(results).reduce((s, r) => s + r[f], 0);
      const totals = { rows_read: sum("rows_read"), rows_inserted: sum("rows_inserted"), rows_updated: sum("rows_updated") };
      const summary = Object.entries(results)
        .map(([t, r]) => `${t}: ${r.rows_inserted} new, ${r.rows_updated} updated of ${r.rows_read}`)
        .join("; ");
      await logRun(
        { run_id, started_at, source, read: totals.rows_read, inserted: totals.rows_inserted, status: "success",
          notes: [batch.notes, summary].filter(Boolean).join(" | ") },
        q,
      );
      return { run_id, status: "success" as const, ...totals, results };
    });
    if (batch.transactions) await syncDetected();
    if (batch.transactions) await import("./money-back").then((m) => m.scanMoneyBack());
    return saved;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    await logRun({ run_id, started_at, source, read: 0, inserted: 0, status: "error", notes: reason.slice(0, 500) }).catch(() => undefined);
    throw error;
  }
}

export async function listRuns(limit = 50) {
  return sql(
    `select run_id, started_at, source, rows_read, rows_inserted, status, notes from ingest_runs
     order by started_at desc nulls last limit ${limit}`,
  );
}

