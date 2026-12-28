import { sql } from "./db";
import { LEDGER } from "./sync";
import { listTransactions, type TransactionFilter } from "./transactions";

/** Quotes a CSV cell. Text a spreadsheet would run as a formula gets a leading apostrophe. */
function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  let s = Array.isArray(v) ? v.join("; ") : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(columns: readonly string[], rows: Record<string, unknown>[]): string {
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}

const TXN_COLUMNS = [
  "transaction_id", "txn_date", "merchant", "merchant_raw", "amount", "currency", "status", "category", "account_id",
  "account_name", "institution", "last4", "tags", "notes", "reviewed", "excluded", "recurring_id", "source",
];

export async function exportTransactions(filter: TransactionFilter) {
  const { items } = await listTransactions({ ...filter, limit: 100_000, offset: 0 });
  return toCsv(TXN_COLUMNS, items.map((t) => ({ ...t, category: t.category_name })));
}

export const EXPORTS = {
  accounts: { columns: LEDGER.accounts.columns, order: "account_id" },
  trades: { columns: LEDGER.trades.columns, order: "trade_date, trade_key" },
  cash_flows: { columns: LEDGER.cash_flows.columns, order: "flow_date, flow_key" },
  positions_snapshots: { columns: LEDGER.positions_snapshots.columns, order: "snapshot_date, snapshot_key" },
  balance_history: { columns: ["account_id", "balance_date", "balance", "source"], order: "balance_date, account_id" },
  ingest_runs: {
    columns: ["run_id", "started_at", "source", "rows_read", "rows_inserted", "status", "notes"], order: "started_at",
  },
} as const;
export type ExportTable = keyof typeof EXPORTS;

export async function exportTable(table: ExportTable) {
  const { columns, order } = EXPORTS[table];
  return toCsv(columns, await sql(`select ${columns.join(", ")} from ${table} order by ${order}`));
}
