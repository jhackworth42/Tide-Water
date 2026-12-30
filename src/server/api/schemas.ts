import { z } from "zod";
import { isDate } from "@/lib/dates";
import { addressProblem, EVM_CHAINS, WALLET_KINDS } from "@/lib/wallets";
import { KINDS } from "../accounts";
import { CREDIT_CADENCES } from "../credits";
import { CADENCES } from "../recurring";

const text = (max = 500) => z.string().max(max);
export const id = text(200).min(1);

export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}/, "Use YYYY-MM-DD")
  .transform((s) => s.slice(0, 10))
  .refine(isDate, "Not a real calendar date")
  .describe("Calendar date, YYYY-MM-DD");

export const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/, "Use YYYY-MM")
  .transform((s) => `${s.slice(0, 7)}-01`)
  .describe("Month, YYYY-MM");

/** Ledger timestamps are stored without a zone, in UTC, so an offset is converted first. */
const timestampUtc = z
  .string()
  .refine((s) => /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.test(s), "Use an ISO 8601 timestamp")
  .refine((s) => !Number.isNaN(Date.parse(s.replace(" ", "T"))), "Not a real timestamp")
  .transform((s) => {
    const zone = s.match(/(Z|[+-]\d{2}:?\d{2})$/)?.[1];
    if (s.length <= 10 || !zone || /^(Z|[+-]00:?00)$/.test(zone)) return s.replace(/\s*(Z|[+-]00:?00)$/, "");
    return new Date(s.replace(" ", "T")).toISOString().replace("Z", "");
  })
  .describe("Timestamp in UTC, ISO 8601");

const num = z.union([
  z.number(),
  z.string().regex(/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/, "Not a number").transform(Number),
]);
const cents = num.refine((n) => Math.abs(n) < 1e12, "Amount is too large");

const optional = <T extends z.ZodType>(s: T) => s.nullable().optional();

/** Splits a comma-separated query value into a list. */
export const list = z.string().max(4000).transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
export const flag = z.enum(["true", "false"]).transform((s) => s === "true");
/** A whole number, or the text of one from a CSV. */
const count = z.union([z.number().int(), z.string().trim().regex(/^\d+(\.0)?$/, "Not a whole number").transform(Number)]);
export const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
export const range = z.enum(["1M", "3M", "6M", "YTD", "1Y", "ALL"]);

/* ---- ledger rows: the columns of db.py ---- */

const person = {
  source: optional(text(100)),
  account_id: optional(id),
  institution: optional(text(200)),
  account_name: optional(text(200)),
};

const profile = {
  kind: z.enum(KINDS).optional().describe("App account group. Guessed from account_type when left out."),
  nickname: optional(text(100)),
  credit_limit: optional(cents),
  apr: optional(num),
  annual_fee: optional(cents),
  statement_balance: optional(cents),
  minimum_payment: optional(cents),
  statement_day: optional(z.number().int().min(1).max(31)),
  due_day: optional(z.number().int().min(1).max(31)),
  next_payment_due_date: optional(date).describe("Issuer payment due date, YYYY-MM-DD. Used instead of the estimated due day."),
  include_in_net_worth: z.boolean().optional(),
  notes: optional(text(2000)),
};

const balance = cents.describe("What the account holds. For credit cards and loans, the amount owed as a positive number.");

export const accountRow = z.object({
  account_id: id,
  institution: optional(text(200)),
  account_name: optional(text(200)),
  account_type: optional(text(100)),
  last4: optional(text(20)),
  source: optional(text(100)),
  active: optional(z.boolean()),
  institution_id: optional(text(40)),
  subtype: optional(text(80)),
  type: optional(text(80)),
  name: optional(text(200)),
  official_name: optional(text(200)),
  ...profile,
  balance: balance.optional(),
  balance_date: date.optional(),
});

export const tradeRow = z.object({
  trade_key: id.optional().describe("Primary key. Send your ledger's stable_hash; if left out, one is derived from the row."),
  ...person,
  trade_date: optional(date),
  trade_ts_utc: optional(timestampUtc),
  asset: optional(text(100)),
  asset_name: optional(text(300)),
  asset_class: optional(text(100)),
  side: optional(text(50)),
  quantity: optional(num),
  price: optional(num),
  notional_usd: optional(num),
  fee: optional(num),
  fee_asset: optional(text(50)),
  order_id: optional(text(200)),
  tx_hash: optional(text(200)),
  raw_type: optional(text(200)),
  is_cash_sweep: optional(z.boolean()),
  institution_id: optional(text(40)),
  ticker_symbol: optional(text(100)),
  unofficial_currency_code: optional(text(40)),
  iso_currency_code: optional(text(20)),
  security_name: optional(text(300)),
  security_type: optional(text(80)),
  investment_transaction_id: optional(text(200)),
  type: optional(text(80)),
  subtype: optional(text(80)),
  amount: optional(num),
  fees: optional(num),
  date: optional(date),
  transaction_datetime: optional(timestampUtc),
});

export const cashFlowRow = z.object({
  flow_key: id.optional().describe("Primary key. Derived from the row when left out."),
  ...person,
  flow_date: optional(date),
  flow_ts_utc: optional(timestampUtc),
  flow_type: optional(text(100)).describe("deposit, withdrawal, transfer, dividend, fee, funding, ..."),
  asset: optional(text(100)),
  amount: optional(num).describe("Signed: positive is money in, negative is money out"),
  currency: optional(text(20)),
  notes: optional(text(2000)),
});

export const positionRow = z.object({
  snapshot_key: id.optional().describe("Primary key. Derived from source, account, date and asset when left out."),
  snapshot_date: date.optional().describe("Defaults to today when a holdings pull leaves the date out."),
  ...person,
  asset: optional(text(100)),
  asset_name: optional(text(300)),
  quantity: optional(num),
  price: optional(num),
  value_usd: optional(num),
  cost_basis_usd: optional(num),
  institution_id: optional(text(40)),
  ticker_symbol: optional(text(100)),
  unofficial_currency_code: optional(text(40)),
  iso_currency_code: optional(text(20)),
  security_name: optional(text(300)),
  security_type: optional(text(80)),
  institution_price: optional(num),
  institution_value: optional(num),
  cost_basis: optional(num),
  institution_price_as_of: optional(text(40)),
  account_type: optional(text(100)),
  name: optional(text(200)),
  official_name: optional(text(200)),
});

export const balanceRow = z.object({
  account_id: id,
  balance_date: date,
  balance,
  source: optional(text(100)),
});

export const runRow = z.object({
  run_id: id,
  started_at: optional(timestampUtc),
  source: optional(text(100)),
  rows_read: optional(count),
  rows_inserted: optional(count),
  status: optional(text(50)),
  notes: optional(text(2000)),
});

const amount = cents.describe("Signed: negative is money out (a purchase), positive is money in");
const tags = z.array(text(60).min(1)).max(30);

export const transactionRow = z.object({
  transaction_id: id.optional().describe("Primary key. Derived from source, account, date, amount and merchant when left out."),
  account_id: id,
  txn_date: date,
  merchant: text(300).min(1),
  merchant_raw: optional(text(500)).describe("The bank's own description. Rules match on it too."),
  amount,
  currency: optional(text(10)),
  status: z.enum(["posted", "pending"]).optional(),
  pending_transaction_id: optional(id).describe("Id this charge had while pending. Its edits carry over."),
  category: optional(text(100)).describe("A category id or name"),
  category_group: optional(text(100)),
  tags: tags.optional(),
  notes: optional(text(2000)),
  reviewed: z.boolean().optional(),
  excluded: z.boolean().optional(),
  source: optional(text(100)),
});

/* ---- sync envelopes ---- */

const MAX_ROWS = 5000;
const options = {
  source: text(100).min(1).optional().describe("Where the rows came from. Shown in sync history."),
  run_id: id.optional().describe("Your own run id. Generated in db.py's format when left out."),
  notes: text(1000).optional(),
  update: z.boolean().optional().describe("Refresh rows that already exist. On by default for accounts and positions, off for trades and cash flows."),
};
const rowsOf = <T extends z.ZodType>(row: T) => z.object({ ...options, rows: z.array(row).max(MAX_ROWS) });

export const syncAccounts = rowsOf(accountRow);
export const syncTrades = rowsOf(tradeRow);
export const syncCashFlows = rowsOf(cashFlowRow);
export const syncPositions = rowsOf(positionRow);
export const syncBalances = rowsOf(balanceRow);
export const syncTransactions = z.object({
  ...options,
  create_categories: z.boolean().optional().describe("Create categories the app does not know instead of reporting them"),
  rows: z.array(transactionRow).max(MAX_ROWS),
});
export const syncBatchBody = z
  .object({
    ...options,
    create_categories: z.boolean().optional(),
    accounts: z.array(accountRow).max(MAX_ROWS).optional(),
    balances: z.array(balanceRow).max(MAX_ROWS).optional(),
    transactions: z.array(transactionRow).max(MAX_ROWS).optional(),
    trades: z.array(tradeRow).max(MAX_ROWS).optional(),
    cash_flows: z.array(cashFlowRow).max(MAX_ROWS).optional(),
    positions: z.array(positionRow).max(MAX_ROWS).optional().describe("Rows for positions_snapshots"),
    ingest_runs: z.array(runRow).max(MAX_ROWS).optional().describe("Your ledger's own run history, if you want it here too"),
  })
  .refine(
    (b) => [b.accounts, b.balances, b.transactions, b.trades, b.cash_flows, b.positions, b.ingest_runs].some((x) => x?.length),
    "Send at least one row",
  );

/* ---- app records ---- */

export const accountCreate = z.object({
  account_id: id.optional(),
  account_name: text(200).min(1),
  institution: optional(text(200)),
  account_type: optional(text(100)),
  last4: optional(text(20)),
  active: z.boolean().optional(),
  ...profile,
  kind: z.enum(KINDS),
  balance: balance.optional(),
});
export const accountPatch = z.object({
  account_name: text(200).min(1).optional(),
  institution: optional(text(200)),
  account_type: optional(text(100)),
  last4: optional(text(20)),
  active: z.boolean().optional(),
  ...profile,
  balance: balance.optional(),
});

const transactionFields = {
  account_id: id,
  txn_date: date,
  merchant: text(300).min(1),
  amount,
  status: z.enum(["posted", "pending"]).optional(),
  category_id: optional(id),
  tags: tags.optional(),
  notes: optional(text(2000)),
  reviewed: z.boolean().optional(),
  excluded: z.boolean().optional().describe("Leave out of budgets, spending and income"),
  recurring_id: optional(id),
};
export const transactionCreate = z.object(transactionFields);
export const transactionPatch = transactionCreate.partial();
export const transactionBulk = z.object({
  transaction_ids: z.array(id).min(1).max(5000),
  changes: z
    .object({
      category_id: optional(id),
      reviewed: z.boolean().optional(),
      excluded: z.boolean().optional(),
      notes: optional(text(2000)),
      merchant: text(300).min(1).optional(),
      add_tags: tags.optional(),
      remove_tags: tags.optional(),
    })
    .strict(),
});
export const splitsBody = z.object({
  splits: z.array(z.object({ category_id: optional(id), amount, notes: optional(text(500)) })).max(20)
    .describe("Parts that add up to the transaction amount. An empty list removes the split."),
});
export const transactionQuery = z.object({
  search: text(200).optional().describe("Words to find in the merchant, bank description, category, account, tags, notes or amount"),
  account_id: list.optional().describe("One or more account ids, separated by commas"),
  category_id: list.optional().describe('One or more category ids, separated by commas. "none" finds uncategorized.'),
  from: date.optional(),
  to: date.optional(),
  min_amount: z.coerce.number().min(0).optional().describe("Smallest amount, ignoring sign"),
  max_amount: z.coerce.number().min(0).optional().describe("Largest amount, ignoring sign"),
  status: z.enum(["posted", "pending"]).optional(),
  recurring: flag.optional(),
  reimbursable: flag.optional().describe("true returns charges on a reimbursable recurring series"),
  reviewed: flag.optional().describe("false returns the review queue"),
  excluded: flag.optional(),
  tag: text(60).optional(),
  kind: z.enum(["expense", "income", "transfer"]).optional(),
  sort: text(200).optional().describe("Comma-separated field:asc or field:desc. Fields: date, merchant, amount, category, account, status, reviewed, excluded"),
  limit: int(1, 2000).optional(),
  offset: int(0, 1_000_000).optional(),
});

const ruleFields = {
  name: optional(text(100)),
  priority: z.number().int().min(0).max(100000).optional().describe("Lower runs first. The first rule to set a field wins."),
  enabled: z.boolean().optional(),
  match_type: z.enum(["contains", "exact", "regex"]).optional().describe("How the pattern is compared with the merchant and bank description. Case is ignored."),
  pattern: text(300).optional(),
  account_id: optional(id),
  min_amount: optional(cents).describe("Smallest amount, ignoring sign"),
  max_amount: optional(cents).describe("Largest amount, ignoring sign"),
  set_category_id: optional(id),
  add_tags: tags.optional(),
  rename_to: optional(text(300)),
  set_excluded: optional(z.boolean()),
  mark_reviewed: z.boolean().optional(),
};
export const ruleBody = z.object(ruleFields);
export const ruleApply = z.object({
  dry_run: z.boolean().optional().describe("Count what would change without changing it"),
  overwrite_manual: z.boolean().optional().describe("Also change categories someone picked by hand"),
});

export const categoryPatch = z.object({
  name: text(60).min(1).optional(),
  group_name: text(60).min(1).optional(),
  kind: z.enum(["expense", "income", "transfer"]).optional(),
  icon: text(40).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex color such as #69c98a").optional(),
  is_fixed: z.boolean().optional().describe("Fixed costs are budgeted but not paced by day"),
  archived: z.boolean().optional(),
  sort: z.number().int().optional(),
});
export const categoryCreate = categoryPatch.extend({ name: text(60).min(1) });

export const budgetBody = z.object({
  category_id: id,
  month: month.optional(),
  amount: cents.refine((n) => n >= 0, "A budget cannot be negative").nullable(),
  rollover: z.boolean().optional(),
  scope: z.enum(["forward", "month"]).optional().describe('"forward" (default) applies from this month on, "month" to this month only'),
});

export const recurringPatch = z.object({
  name: text(100).min(1).optional(),
  item_type: z.enum(["bill", "subscription", "income"]).optional(),
  merchant_match: optional(text(200)).describe("Text that links transactions to this item. Defaults to the name."),
  category_id: optional(id),
  account_id: optional(id),
  amount: cents.refine((n) => n >= 0, "Send a positive amount").optional(),
  cadence: z.enum(CADENCES).optional(),
  next_due_date: date.optional(),
  status: z.enum(["active", "paused", "canceled"]).optional(),
  notes: optional(text(2000)),
});
export const recurringCreate = recurringPatch.extend({
  name: text(100).min(1),
  amount: cents.refine((n) => n >= 0, "Send a positive amount"),
  next_due_date: date,
});

export const creditPatch = z.object({
  account_id: id.optional(),
  name: text(100).min(1).optional(),
  category: text(50).optional().describe("airline, hotel, dining, shopping, travel, ..."),
  amount_total: cents.refine((n) => n >= 0, "Send a positive amount").optional(),
  amount_used: cents.refine((n) => n >= 0, "Send a positive amount").optional(),
  cadence: z.enum(CREDIT_CADENCES).optional(),
  period_start: date.optional(),
  expires_on: date.optional(),
  auto_renew: z.boolean().optional().describe("Start a new period with nothing used after the credit expires"),
  notes: optional(text(2000)),
});
export const creditCreate = creditPatch.extend({
  account_id: id,
  name: text(100).min(1),
  amount_total: cents.refine((n) => n >= 0, "Send a positive amount"),
});

const walletFields = {
  label: optional(text(60)).describe("A name for it, such as Cold storage"),
  chains: z.array(z.enum(EVM_CHAINS)).max(EVM_CHAINS.length).optional().describe("EVM wallets only. Every chain when left out."),
};
export const walletCreate = z.object({
  address: text(500).describe("The public address: 0x and 40 hex characters for evm and hyperliquid, base58 for solana. Never a private key."),
  kind: z.enum(WALLET_KINDS),
  ...walletFields,
}).superRefine((w, ctx) => {
  const message = addressProblem(w.kind, w.address);
  if (message) ctx.addIssue({ code: "custom", path: ["address"], message });
});
export const walletPatch = z.object({
  ...walletFields,
  enabled: z.boolean().optional().describe("Off, syncing every wallet skips this one. Its last balance still counts."),
});

export const tradeQuery = z.object({
  account_id: id.optional(),
  asset: text(100).optional(),
  side: text(50).optional(),
  asset_class: text(100).optional(),
  from: date.optional(),
  to: date.optional(),
  search: text(200).optional(),
  include_cash_sweeps: flag.optional().describe("Cash sweeps are left out unless this is true"),
  limit: int(1, 2000).optional(),
  offset: int(0, 1_000_000).optional(),
});
export const cashFlowQuery = z.object({
  account_id: id.optional(),
  flow_type: text(100).optional(),
  from: date.optional(),
  to: date.optional(),
  limit: int(1, 2000).optional(),
  offset: int(0, 1_000_000).optional(),
});
