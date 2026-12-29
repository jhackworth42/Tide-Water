import { addDays, diffDays } from "@/lib/dates";

export type Cadence = "weekly" | "biweekly" | "monthly" | "quarterly" | "semiannual" | "annual";

export type CountedTxn = {
  transaction_id: string;
  account_id: string;
  account_name: string | null;
  txn_date: string;
  merchant: string;
  amount: number;
  status: string;
  excluded: boolean;
  include_in_net_worth: boolean;
  category_id: string | null;
  category_name: string | null;
  category_kind: string | null;
};

export type DetectedSeries = {
  series_key: string;
  name: string;
  merchant_match: string;
  amount: number;
  previous_amount: number | null;
  cadence: Cadence;
  item_type: "bill" | "subscription" | "income";
  account_id: string;
  account_name: string | null;
  category_id: string | null;
  times_seen: number;
  first_seen: string;
  last_date: string;
  last_amount: number;
  next_due_date: string;
  state: "active" | "stopped";
  price_changed: boolean;
  is_new: boolean;
  transaction_ids: string[];
};

const CADENCE_DAYS: Record<Cadence, number> = {
  weekly: 7, biweekly: 14, monthly: 30, quarterly: 91, semiannual: 182, annual: 365,
};

const BANDS: [Cadence, number, number][] = [
  ["weekly", 5, 9],
  ["biweekly", 12, 18],
  ["monthly", 25, 36],
  ["quarterly", 80, 100],
  ["semiannual", 160, 200],
  ["annual", 350, 380],
];

const WIRE = /variant|first citizens/i;

/** Merchant text with card noise removed, so the same payee groups together. */
export function normalizeMerchant(raw: string) {
  return raw
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/^(sq \*|tst\*|paypal \*|pos debit |pos )/i, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b\d{3,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function similar(a: number, b: number) {
  const gap = Math.abs(a - b);
  return gap <= Math.max(3, Math.max(a, b) * 0.25);
}

function cadenceOf(dates: string[]): Cadence | null {
  if (dates.length < 2) return null;
  const gaps = dates.slice(1).map((d, i) => diffDays(dates[i], d)).filter((g) => g > 0);
  if (gaps.length === 0) return null;
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const band = BANDS.find(([, lo, hi]) => median >= lo && median <= hi);
  if (!band) return null;
  const fit = gaps.filter((g) => g >= band[1] && g <= band[2]).length;
  if (fit / gaps.length < 0.6) return null;
  if (dates.length < 3 && !["quarterly", "semiannual", "annual"].includes(band[0])) return null;
  return band[0];
}

function itemType(txn: CountedTxn): DetectedSeries["item_type"] {
  if (txn.amount > 0) return "income";
  const cat = `${txn.category_id ?? ""} ${txn.category_name ?? ""}`.toLowerCase();
  if (/subscri/.test(cat)) return "subscription";
  if (/rent|utilit|insur|bill|mortgage|phone|internet/.test(cat)) return "bill";
  return "subscription";
}

/** Transactions that should count: posted or unmatched pending, on accounts that count, not excluded. */
export function countedTransactions(rows: CountedTxn[]) {
  const eligible = rows.filter((r) => !r.excluded && r.include_in_net_worth && r.category_kind !== "transfer");
  const posted = eligible.filter((r) => r.status !== "pending");
  return eligible.filter((row) => {
    if (row.status !== "pending") return true;
    return !posted.some((p) =>
      p.account_id === row.account_id
      && normalizeMerchant(p.merchant) === normalizeMerchant(row.merchant)
      && Math.abs(Math.abs(p.amount) - Math.abs(row.amount)) < 0.01
      && Math.abs(diffDays(p.txn_date, row.txn_date)) <= 4,
    );
  });
}

function nextDate(last: string, cadence: Cadence) {
  return addDays(last, CADENCE_DAYS[cadence]);
}

export function seriesState(lastDate: string, cadence: Cadence, today: string): "active" | "stopped" {
  return diffDays(lastDate, today) > CADENCE_DAYS[cadence] * 1.5 ? "stopped" : "active";
}

/** Group counted charges into recurring series. */
export function detectSeries(rows: CountedTxn[], today: string): DetectedSeries[] {
  const counted = countedTransactions(rows).filter((r) => {
    if (r.amount > 0 && WIRE.test(`${r.merchant} ${r.account_name ?? ""}`)) return false;
    return Math.abs(r.amount) >= 1;
  });
  const groups = new Map<string, CountedTxn[]>();
  for (const row of counted) {
    const key = `${normalizeMerchant(row.merchant)}|${row.amount > 0 ? "in" : "out"}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const out: DetectedSeries[] = [];
  for (const [merchantKey, list] of groups) {
    const ordered = [...list].sort((a, b) => a.txn_date.localeCompare(b.txn_date) || a.transaction_id.localeCompare(b.transaction_id));
    const clusters: CountedTxn[][] = [];
    for (const row of ordered) {
      const amount = Math.abs(row.amount);
      const cluster = clusters.find((c) => similar(Math.abs(c[c.length - 1].amount), amount) || similar(Math.abs(c[0].amount), amount));
      if (cluster) cluster.push(row);
      else clusters.push([row]);
    }
    for (const cluster of clusters) {
      const dates = [...new Set(cluster.map((r) => r.txn_date))].sort();
      const cadence = cadenceOf(dates);
      if (!cadence) continue;
      const last = cluster[cluster.length - 1];
      const cat = `${last.category_id ?? ""} ${last.category_name ?? ""}`.toLowerCase();
      const known = /subscri|rent|utilit|insur|bill|loan|phone|internet|mortgage|paycheck|income|payroll/.test(cat)
        || /gusto|payroll|rent|insurance|electric|internet|spotify|netflix|disney/.test(normalizeMerchant(last.merchant));
      if (!known) continue;
      const prev = [...cluster].reverse().find((r) => Math.abs(r.amount) !== Math.abs(last.amount));
      const amount = Math.abs(last.amount);
      const previous = prev ? Math.abs(prev.amount) : null;
      const first = cluster[0].txn_date;
      out.push({
        series_key: `${merchantKey}|${Math.round(Math.abs(cluster[0].amount))}`,
        name: last.merchant,
        merchant_match: normalizeMerchant(last.merchant),
        amount,
        previous_amount: previous,
        cadence,
        item_type: itemType(last),
        account_id: last.account_id,
        account_name: last.account_name,
        category_id: last.category_id,
        times_seen: cluster.length,
        first_seen: first,
        last_date: last.txn_date,
        last_amount: amount,
        next_due_date: nextDate(last.txn_date, cadence),
        state: seriesState(last.txn_date, cadence, today),
        price_changed: previous != null && Math.abs(previous - amount) >= 0.5,
        is_new: diffDays(first, today) <= 60,
        transaction_ids: cluster.map((r) => r.transaction_id),
      });
    }
  }
  return out.sort((a, b) => b.amount - a.amount);
}
