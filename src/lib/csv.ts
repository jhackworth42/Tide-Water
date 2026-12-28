import type { Kind } from "@/server/accounts";
import { isDate } from "./dates";

export type Cells = Record<string, string>;
export const FIELDS = ["date", "merchant", "amount", "debit", "credit", "category", "account", "last4", "tags", "notes", "status", "excluded", "id"] as const;
export type FieldName = (typeof FIELDS)[number];
export type Mapping = Partial<Record<FieldName, string>>;

const NAMES: Record<FieldName, string[]> = {
  date: ["date", "txn_date", "transaction date", "trans. date", "trans date", "posted date", "posting date", "post date"],
  merchant: ["name", "merchant", "description", "payee", "merchant name", "details", "transaction"],
  amount: ["amount", "transaction amount", "amount (usd)", "value"],
  debit: ["debit", "withdrawal", "withdrawals", "money out", "outflow"],
  credit: ["credit", "deposit", "deposits", "money in", "inflow"],
  category: ["category"],
  account: ["account_id", "account", "account name", "account_name"],
  last4: ["account mask", "last4", "account number", "card no.", "mask"],
  tags: ["tags", "labels", "tag"],
  notes: ["note", "notes", "memo"],
  status: ["status"],
  excluded: ["excluded", "exclude"],
  id: ["transaction_id", "transaction id", "id"],
};

/** Matches columns to fields by the names banks and other finance apps use. */
export function guessMapping(headers: string[]): Mapping {
  const taken = new Set<string>();
  const out: Mapping = {};
  for (const f of FIELDS) {
    const hit = NAMES[f].map((n) => headers.find((h) => h.trim().toLowerCase() === n && !taken.has(h))).find(Boolean);
    if (!hit) continue;
    out[f] = hit;
    taken.add(hit);
  }
  return out;
}

/** Copilot Money's export writes spending as positive numbers, the opposite of this app. */
export const isCopilotExport = (headers: string[]) => {
  const h = new Set(headers.map((x) => x.trim().toLowerCase()));
  return h.has("parent category") && h.has("account mask");
};

export function parseMoney(text: string | undefined): number | null {
  const s = (text ?? "").trim().replace(/\u2212/g, "-");
  if (!s) return null;
  const digits = s.replace(/[$€£,\s()+]/g, "").replace(/^(.*)-$/, "-$1");
  const n = digits ? Number(digits) : NaN;
  if (!Number.isFinite(n)) return null;
  return s.startsWith("(") && s.endsWith(")") ? -Math.abs(n) : n;
}

export function parseDate(text: string | undefined, dayFirst = false): string | null {
  const s = (text ?? "").trim();
  const pad = (n: string) => n.padStart(2, "0");
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  let out: string | null = null;
  if (m) out = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/))) {
    const [month, day] = dayFirst ? [m[2], m[1]] : [m[1], m[2]];
    out = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(month)}-${pad(day)}`;
  } else {
    const t = Date.parse(`${s} UTC`);
    if (/[a-z]{3}/i.test(s) && !Number.isNaN(t)) out = new Date(t).toISOString().slice(0, 10);
  }
  return out && isDate(out) ? out : null;
}

const yes = (s: string | undefined) => /^(true|yes|y|1)$/i.test((s ?? "").trim());
/** Undoes the apostrophe our own exports put before text a spreadsheet could run. */
const plain = (s: string | undefined) => (s ?? "").trim().replace(/^'(?=[=+\-@])/, "");

async function shortHash(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

export type KnownAccount = { account_id: string; name: string; account_name: string | null; last4: string | null };
export type ImportRow = {
  transaction_id: string; account_id: string; txn_date: string; merchant: string; amount: number;
  category: string | null; tags: string[]; notes: string | null; status: "posted" | "pending"; excluded: boolean; reviewed: boolean;
};
export type ImportPlan = {
  rows: ImportRow[];
  new_accounts: { account_id: string; account_name: string; last4: string | null; kind: Kind }[];
  problems: { line: number; reason: string }[];
};

const guessKind = (name: string): Kind =>
  /credit|card|visa|mastercard|amex|express|sapphire|freedom|venture|discover|platinum/i.test(name) && !/debit|credit union/i.test(name) ? "credit"
    : /loan|mortgage/i.test(name) ? "loan" : /broker|invest|\bira\b|401|roth/i.test(name) ? "investment" : "cash";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Turns parsed CSV lines into transactions. Ids come from each line's contents, so
 * importing the same file again adds nothing, while two identical purchases stay two.
 */
export async function planImport(lines: Cells[], map: Mapping, opts: { flip: boolean; account_id: string; accounts: KnownAccount[] }): Promise<ImportPlan> {
  const at = (r: Cells, f: FieldName) => (map[f] ? r[map[f]] : undefined);
  const dayFirst = lines.some((r) => Number(at(r, "date")?.match(/^(\d{1,2})[-/.]\d{1,2}[-/.]\d{2,4}/)?.[1]) > 12);
  const plan: ImportPlan = { rows: [], new_accounts: [], problems: [] };
  const seen = new Map<string, number>();

  for (const [i, r] of lines.entries()) {
    const bad = (reason: string) => plan.problems.push({ line: i + 2, reason });
    const date = parseDate(at(r, "date"), dayFirst);
    if (!date) { bad(`No readable date in "${at(r, "date") ?? ""}"`); continue; }
    const merchant = plain(at(r, "merchant"));
    if (!merchant) { bad("No name"); continue; }
    let amount = parseMoney(at(r, "amount"));
    if (amount === null && (map.debit || map.credit)) {
      const [out, into] = [parseMoney(at(r, "debit")), parseMoney(at(r, "credit"))];
      if (out !== null || into !== null) amount = Math.abs(into ?? 0) - Math.abs(out ?? 0);
    }
    if (amount === null) { bad("No readable amount"); continue; }
    if (opts.flip) amount = -amount;
    amount = Math.round(amount * 100) / 100 || 0;

    let account_id = opts.account_id;
    const name = plain(at(r, "account"));
    if (!account_id) {
      if (!name) { bad("No account"); continue; }
      const last4 = plain(at(r, "last4")).slice(-4) || null;
      const same = (a: KnownAccount) => [a.name, a.account_name].some((x) => x?.toLowerCase() === name.toLowerCase());
      const known = opts.accounts.find((a) => a.account_id === name)
        ?? opts.accounts.find((a) => same(a) && (!last4 || !a.last4 || a.last4 === last4));
      account_id = known?.account_id ?? ["csv", slug(name) || "account", last4].filter(Boolean).join("-");
      if (!known && !plan.new_accounts.some((a) => a.account_id === account_id)) plan.new_accounts.push({ account_id, account_name: name, last4, kind: guessKind(name) });
    }
    const key = [account_id, date, amount, merchant].join("|");
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    plan.rows.push({
      transaction_id: plain(at(r, "id")) || `csv_${await shortHash(`${key}|${nth}`)}`,
      account_id, txn_date: date, merchant, amount,
      category: plain(at(r, "category")) || null,
      tags: [...new Set(plain(at(r, "tags")).split(/[;,]/).map((t) => t.trim()).filter(Boolean))],
      notes: plain(at(r, "notes")) || null,
      status: /pending/i.test(at(r, "status") ?? "") ? "pending" : "posted",
      excluded: yes(at(r, "excluded")),
      reviewed: true,
    });
  }
  return plan;
}

const LEDGER_KEYS = [["trade_key", "trades"], ["flow_key", "cash_flows"], ["snapshot_key", "positions"], ["run_id", "ingest_runs"], ["balance_date", "balances"], ["account_type", "accounts"]] as const;
/** Recognizes a table exported from this app or straight from the DuckDB ledger. */
export function ledgerTable(headers: string[]) {
  const has = new Set(headers.map((h) => h.trim()));
  if (has.has("transaction_id")) return null;
  return LEDGER_KEYS.find(([k]) => has.has(k))?.[1] ?? null;
}

export const ledgerRows = (lines: Cells[]) =>
  lines.map((r) => Object.fromEntries(
    Object.entries(r).filter(([k]) => k !== "ingested_at").map(([k, v]) => {
      const s = plain(v);
      return [k, s === "" || /^(nan|nat|none|null)$/i.test(s) ? null : /^(true|false)$/i.test(s) ? s.toLowerCase() === "true" : s];
    }),
  ));

