import { sql, withTx, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { getCategory } from "./categories";
import { newId, round2 } from "./settings";

export type Split = { split_id: string; category_id: string | null; amount: number; notes: string | null };
export type Transaction = {
  transaction_id: string;
  account_id: string;
  account_name: string | null;
  institution: string | null;
  last4: string | null;
  txn_date: string;
  merchant: string;
  merchant_raw: string | null;
  /** Negative is money out, positive is money in. */
  amount: number;
  currency: string;
  status: "posted" | "pending";
  category_id: string | null;
  category_name: string | null;
  category_source: string;
  tags: string[];
  notes: string | null;
  reviewed: boolean;
  excluded: boolean;
  recurring_id: string | null;
  source: string;
  splits: Split[];
  /** expense, income, or transfer. Transfers stay out of spending totals. */
  category_kind: "expense" | "income" | "transfer";
};

export type TransactionFilter = {
  search?: string;
  account_id?: string[];
  category_id?: string[];
  from?: string;
  to?: string;
  min_amount?: number;
  max_amount?: number;
  status?: "posted" | "pending";
  recurring?: boolean;
  reimbursable?: boolean;
  reviewed?: boolean;
  excluded?: boolean;
  tag?: string;
  kind?: "expense" | "income" | "transfer";
  sort?: string;
  limit?: number;
  offset?: number;
};

const SORTABLE: Record<string, string> = {
  date: "t.txn_date",
  merchant: "lower(t.merchant)",
  amount: "t.amount",
  category: "lower(c.name)",
  account: "lower(coalesce(p.nickname, a.account_name))",
  status: "t.status",
  reviewed: "t.reviewed",
  excluded: "t.excluded",
};

const FROM = `from transactions t
  left join categories c on c.category_id = t.category_id
  left join accounts a on a.account_id = t.account_id
  left join account_profiles p on p.account_id = t.account_id`;

const COLUMNS = `t.transaction_id, t.account_id, coalesce(p.nickname, a.account_name) as account_name, a.institution,
  a.last4, t.txn_date, t.merchant, t.merchant_raw, t.amount, t.currency, t.status, t.category_id,
  c.name as category_name, t.category_source, t.tags, t.notes, t.reviewed, t.excluded, t.recurring_id, t.source,
  case
    when capital_destination(t.merchant, t.merchant_raw, t.transaction_id) is not null then 'transfer'
    when t.category_id = 'card-payment' or flow_class(t.merchant, t.merchant_raw) = 'card_payment' then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) = 'internal' and (
      lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%internet transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%acctverify%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one bank%'
      or coalesce(c.kind, '') = 'transfer'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%deposit%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%withdrawal%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%xfer%'
    ) then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) in ('variant', 'deposit') then 'income'
    else coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end)
  end as category_kind,
  coalesce((select json_agg(json_build_object('split_id', s.split_id, 'category_id', s.category_id,
    'amount', s.amount, 'notes', s.notes) order by s.position)
    from transaction_splits s where s.transaction_id = t.transaction_id), '[]'::json) as splits`;

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function where(f: TransactionFilter) {
  const params: unknown[] = [];
  const parts: string[] = [];
  const add = (clause: (p: string) => string, value: unknown) => {
    params.push(value);
    parts.push(clause(`$${params.length}`));
  };
  if (f.search?.trim()) {
    for (const word of f.search.trim().split(/\s+/).slice(0, 8)) {
      add(
        (p) => `(t.merchant ilike ${p} or t.merchant_raw ilike ${p} or t.notes ilike ${p} or c.name ilike ${p}
          or a.account_name ilike ${p} or array_to_string(t.tags, ' ') ilike ${p} or t.amount::text ilike ${p})`,
        like(word),
      );
    }
  }
  if (f.account_id?.length) add((p) => `t.account_id = any(${p}::varchar[])`, f.account_id);
  if (f.category_id?.length) {
    const ids = f.category_id.filter((c) => c !== "none");
    const none = f.category_id.includes("none")
      ? "or (t.category_id is null and not exists (select 1 from transaction_splits s where s.transaction_id = t.transaction_id))"
      : "";
    add(
      (p) => `(exists (select 1 from transaction_lines l where l.transaction_id = t.transaction_id
        and l.category_id = any(${p}::text[])) ${none})`,
      ids,
    );
  }
  if (f.from) add((p) => `t.txn_date >= ${p}::date`, f.from);
  if (f.to) add((p) => `t.txn_date <= ${p}::date`, f.to);
  if (f.min_amount !== undefined) add((p) => `abs(t.amount) >= ${p}::numeric`, f.min_amount);
  if (f.max_amount !== undefined) add((p) => `abs(t.amount) <= ${p}::numeric`, f.max_amount);
  if (f.status) add((p) => `t.status = ${p}`, f.status);
  if (f.recurring !== undefined) parts.push(`t.recurring_id is ${f.recurring ? "not null" : "null"}`);
  if (f.reimbursable !== undefined) {
    parts.push(`${f.reimbursable ? "" : "not "}exists (
      select 1 from recurring_items r where r.recurring_id = t.recurring_id and r.reimbursable
    )`);
  }
  if (f.reviewed !== undefined) add((p) => `t.reviewed = ${p}::boolean`, f.reviewed);
  if (f.excluded !== undefined) add((p) => `t.excluded = ${p}::boolean`, f.excluded);
  if (f.tag) add((p) => `${p}::text = any(t.tags)`, f.tag);
  if (f.kind) {
    add(
      (p) => `exists (select 1 from transaction_lines l where l.transaction_id = t.transaction_id and l.line_kind = ${p})`,
      f.kind,
    );
  }
  return { clause: parts.length ? `where ${parts.join(" and ")}` : "", params };
}

function orderBy(sort: string | undefined) {
  const keys = (sort ?? "date:desc").split(",").map((part) => {
    const [key, dir = "asc"] = part.trim().split(":");
    if (!Object.hasOwn(SORTABLE, key) || !["asc", "desc"].includes(dir)) {
      throw badRequest(`Cannot sort by "${part}". Use ${Object.keys(SORTABLE).join(", ")} with :asc or :desc`);
    }
    return `${SORTABLE[key]} ${dir} nulls last`;
  });
  return `order by ${keys.join(", ")}, t.txn_date desc, t.transaction_id`;
}

/** Kind and category checks stay off the joined query. Joining accounts first makes the lines view rescan for every row. */
async function narrowLines(f: TransactionFilter): Promise<TransactionFilter & { line_ids?: string[] }> {
  if (!f.kind && !f.category_id?.length) return f;
  const params: unknown[] = [];
  const parts: string[] = [];
  if (f.kind) {
    params.push(f.kind);
    parts.push(`exists (select 1 from transaction_lines l where l.transaction_id = t.transaction_id and l.line_kind = $${params.length})`);
  }
  if (f.category_id?.length) {
    const ids = f.category_id.filter((c) => c !== "none");
    params.push(ids);
    const none = f.category_id.includes("none")
      ? "or (t.category_id is null and not exists (select 1 from transaction_splits s where s.transaction_id = t.transaction_id))"
      : "";
    parts.push(`(exists (select 1 from transaction_lines l where l.transaction_id = t.transaction_id and l.category_id = any($${params.length}::text[])) ${none})`);
  }
  const rows = await sql<{ transaction_id: string }>(
    `select t.transaction_id from transactions t where ${parts.join(" and ")}`,
    params,
  );
  return { ...f, kind: undefined, category_id: undefined, line_ids: rows.map((row) => row.transaction_id) };
}

export async function listTransactions(f: TransactionFilter = {}) {
  const narrowed = await narrowLines(f);
  const w = where(narrowed);
  if (narrowed.line_ids) {
    w.params.push(narrowed.line_ids);
    w.clause = w.clause ? `${w.clause} and t.transaction_id = any($${w.params.length}::varchar[])` : `where t.transaction_id = any($${w.params.length}::varchar[])`;
  }
  const limit = f.limit ?? 100;
  const offset = f.offset ?? 0;
  if (narrowed.line_ids && narrowed.line_ids.length === 0) {
    return { items: [], total: 0, money_in: 0, money_out: 0, spending_out: 0, limit, offset };
  }
  const items = await sql<Transaction>(`select ${COLUMNS} ${FROM} ${w.clause} ${orderBy(f.sort)} limit ${limit} offset ${offset}`, w.params);
  const [stats] = await sql<{ total: number; money_in: number; money_out: number }>(
    `select count(*) as total, coalesce(sum(t.amount) filter (where t.amount > 0), 0) as money_in,
       coalesce(-sum(t.amount) filter (where t.amount < 0), 0) as money_out
       ${FROM} ${w.clause}`,
    w.params,
  );
  const matched = await sql<{ transaction_id: string }>(`select t.transaction_id ${FROM} ${w.clause}`, w.params);
  const ids = matched.map((row) => row.transaction_id);
  const [spend] = ids.length === 0 ? [{ spending_out: 0 }] : await sql<{ spending_out: number }>(
    `select coalesce(-sum(amount), 0) as spending_out from transaction_lines
     where line_kind = 'expense' and not excluded and transaction_id = any($1::varchar[])`,
    [ids],
  );
  return { items, ...stats, spending_out: spend.spending_out, limit, offset };
}

export async function getTransaction(id: string): Promise<Transaction> {
  const [row] = await sql<Transaction>(`select ${COLUMNS} ${FROM} where t.transaction_id = $1`, [id]);
  if (!row) throw notFound("Transaction");
  return row;
}

export type TransactionInput = {
  account_id?: string;
  txn_date?: string;
  merchant?: string;
  amount?: number;
  status?: "posted" | "pending";
  category_id?: string | null;
  tags?: string[];
  notes?: string | null;
  reviewed?: boolean;
  excluded?: boolean;
  recurring_id?: string | null;
};
export type SplitInput = { category_id?: string | null; amount: number; notes?: string | null };

const EDITABLE = [
  "account_id", "txn_date", "merchant", "amount", "status", "category_id", "tags", "notes", "reviewed",
  "excluded", "recurring_id",
] as const;

async function checkRefs(input: TransactionInput) {
  if (input.category_id) await getCategory(input.category_id);
  if (input.account_id !== undefined) {
    const [a] = await sql("select 1 from accounts where account_id = $1", [input.account_id]);
    if (!a) throw badRequest(`There is no account "${input.account_id}"`);
  }
  if (input.recurring_id) {
    const [r] = await sql("select 1 from recurring_items where recurring_id = $1", [input.recurring_id]);
    if (!r) throw badRequest(`There is no recurring item "${input.recurring_id}"`);
  }
}

export async function createTransaction(
  input: TransactionInput & { account_id: string; txn_date: string; merchant: string; amount: number },
) {
  await checkRefs(input);
  const id = newId("txn");
  await sql(
    `insert into transactions (transaction_id, account_id, txn_date, merchant, amount, status, category_id,
       category_source, tags, notes, reviewed, excluded, recurring_id, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'manual')`,
    [id, input.account_id, input.txn_date, input.merchant, input.amount, input.status ?? "posted",
      input.category_id ?? null, input.category_id ? "user" : "none", input.tags ?? [], input.notes ?? null,
      input.reviewed ?? true, input.excluded ?? false, input.recurring_id ?? null],
  );
  return getTransaction(id);
}

/** Applies the same edit to many transactions. `add_tags` and `remove_tags` adjust each one's own tags. */
export async function updateTransactions(
  ids: string[],
  input: TransactionInput & { add_tags?: string[]; remove_tags?: string[] },
) {
  await checkRefs(input);
  const set: string[] = [];
  const params: unknown[] = [ids];
  const push = (v: unknown) => `$${params.push(v)}`;
  for (const f of EDITABLE) if (input[f] !== undefined) set.push(`${f} = ${push(input[f])}`);
  if (input.category_id !== undefined) set.push("category_source = 'user'");
  if (input.tags === undefined && (input.add_tags?.length || input.remove_tags?.length)) {
    set.push(`tags = (select coalesce(array_agg(distinct x), '{}') from unnest(tags || ${push(input.add_tags ?? [])}::text[]) x
      where x <> all(${push(input.remove_tags ?? [])}::text[]))`);
  }
  if (set.length === 0) throw badRequest("Nothing to change");
  return withTx(async (q) => {
    // Splits must keep adding up to the transaction, so a new amount or category replaces them.
    if (input.amount !== undefined || input.category_id !== undefined) {
      await q("delete from transaction_splits where transaction_id = any($1::varchar[])", [ids]);
    }
    const rows = await q(
      `update transactions set ${set.join(", ")}, updated_at = now()
       where transaction_id = any($1::varchar[]) returning transaction_id`,
      params,
    );
    return { updated: rows.length };
  });
}

export async function updateTransaction(id: string, input: TransactionInput) {
  await getTransaction(id);
  await updateTransactions([id], input);
  return getTransaction(id);
}

export async function deleteTransactions(ids: string[]) {
  const rows = await sql("delete from transactions where transaction_id = any($1::varchar[]) returning 1", [ids]);
  return { deleted: rows.length };
}

/** Replaces a transaction's splits. An empty list removes them. */
export async function setSplits(id: string, splits: SplitInput[]) {
  const txn = await getTransaction(id);
  if (splits.length === 1) throw badRequest("A split needs at least two parts");
  if (splits.length > 0) {
    const sum = round2(splits.reduce((s, x) => s + x.amount, 0));
    if (sum !== round2(txn.amount)) {
      throw badRequest(`The parts add up to ${sum}, but the transaction is ${txn.amount}`);
    }
    for (const id of new Set(splits.map((s) => s.category_id).filter((c): c is string => Boolean(c)))) await getCategory(id);
  }
  await withTx(async (q: Query) => {
    await q("delete from transaction_splits where transaction_id = $1", [id]);
    for (const [i, s] of splits.entries()) {
      await q(
        `insert into transaction_splits (split_id, transaction_id, category_id, amount, notes, position)
         values ($1, $2, $3, $4, $5, $6)`,
        [newId("split"), id, s.category_id ?? null, s.amount, s.notes ?? null, i],
      );
    }
    await q("update transactions set updated_at = now() where transaction_id = $1", [id]);
  });
  return getTransaction(id);
}

export async function listTags() {
  return sql<{ tag: string; count: number }>(
    "select tag, count(*) as count from transactions, unnest(tags) tag group by tag order by count desc, tag",
  );
}
