import { diffDays } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

const COLUMNS = ["fidelity", "robinhood", "coinbase", "kraken", "roth_ira", "401k"] as const;
type Column = (typeof COLUMNS)[number] | "other";
type Kind = "automatic" | "manual" | "unclassified";

type Deposit = {
  date: string;
  column: Column;
  amount: number;
  kind: Kind;
  source: string;
};

const LABELS: Record<Column, string> = {
  fidelity: "Fidelity",
  robinhood: "Robinhood",
  coinbase: "Coinbase",
  kraken: "Kraken",
  roth_ira: "Roth IRA",
  "401k": "401(k)",
  other: "Other",
};

function hay(merchant: string, raw: string | null) {
  return `${merchant} ${raw ?? ""}`.toLowerCase();
}

function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function repeatsWeekly(rows: { date: string; amount: number }[]) {
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${round2(row.amount)}|${weekday(row.date)}`;
    groups.set(key, [...(groups.get(key) ?? []), row.date]);
  }
  const automatic = new Set<string>();
  for (const [key, dates] of groups) {
    const sorted = [...dates].sort();
    if (sorted.length < 3) continue;
    const gaps = sorted.slice(1).map((date, i) => diffDays(sorted[i], date)).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    if (median >= 5 && median <= 10) automatic.add(key);
  }
  return (date: string, amount: number) => automatic.has(`${round2(amount)}|${weekday(date)}`);
}

function fidelityKind(text: string): Kind {
  if (text.includes("fid bkg svc llc moneyline ppd id") || text.includes("orig co name:fid bkg svc")) return "automatic";
  if (text.includes("moneyline z09527685") || (text.includes("online savings") && text.includes("withdraw"))) return "manual";
  if (text.includes("online savings")) return "manual";
  return "unclassified";
}

export async function getInvestingContributions(year = 2026) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("year must be a four-digit year");
  const today = await getToday();
  const accounts = await listAccounts({ include_inactive: true });
  const bankIds = new Set(accounts.filter((a) => a.kind === "cash" || a.kind === "credit").map((a) => a.account_id));
  const rows = await sql<{
    transaction_id: string; account_id: string; txn_date: string; merchant: string; merchant_raw: string | null; amount: number; destination_id: string | null; flow_class: string | null;
  }>(
    `select t.transaction_id, t.account_id, t.txn_date::text as txn_date, t.merchant, t.merchant_raw, t.amount,
            capital_destination(t.merchant, t.merchant_raw, t.transaction_id) as destination_id,
            flow_class(t.merchant, t.merchant_raw) as flow_class
     from transactions t
     where not t.excluded and t.txn_date >= $1::date and t.txn_date <= $2::date`,
    [`${year}-01-01`, `${year}-12-31`],
  );

  const deposits: Deposit[] = [];
  const robinhood: { date: string; amount: number; text: string }[] = [];
  const coinbase: { date: string; amount: number; text: string }[] = [];

  for (const row of rows) {
    if (!bankIds.has(row.account_id) || row.amount >= 0) continue;
    const text = hay(row.merchant, row.merchant_raw);
    if (row.flow_class === "internal" || row.destination_id === "etrade") continue;
    if (text.includes("coinbase card") || text.includes("coinbasecard")) continue;
    const amount = round2(-row.amount);
    const fidelity = row.destination_id === "fidelity" || text.includes("fid bkg svc") || text.includes("moneyline z09527685");
    if (fidelity) {
      deposits.push({ date: row.txn_date, column: "fidelity", amount, kind: fidelityKind(text), source: row.transaction_id });
    } else if (row.destination_id === "robinhood" || text.includes("robinhood")) {
      robinhood.push({ date: row.txn_date, amount, text });
    } else if (row.destination_id === "coinbase") {
      coinbase.push({ date: row.txn_date, amount, text });
    } else if (row.destination_id === "kraken") {
      deposits.push({ date: row.txn_date, column: "kraken", amount, kind: "manual", source: row.transaction_id });
    }
  }

  const robinhoodAuto = repeatsWeekly(robinhood);
  for (const row of robinhood) {
    deposits.push({ date: row.date, column: "robinhood", amount: row.amount, kind: robinhoodAuto(row.date, row.amount) ? "automatic" : "manual", source: "robinhood" });
  }

  const recurring = await sql<{ trade_date: string; amount: number }>(
    `select trade_date::text as trade_date, abs(coalesce(notional_usd, 0)) as amount
     from trades
     where trade_date >= $1::date and trade_date <= $2::date
       and (institution ilike '%coinbase%' or account_name ilike '%coinbase%')
       and lower(coalesce(raw_type, '') || ' ' || coalesce(side, '')) like '%recurring%'`,
    [`${year}-01-01`, `${year}-12-31`],
  );
  if (recurring.length > 0) {
    const keys = new Set(recurring.map((row) => `${row.trade_date.slice(0, 10)}|${round2(row.amount)}`));
    for (const row of coinbase) {
      const hit = keys.has(`${row.date}|${round2(row.amount)}`) || row.text.includes("recurring");
      deposits.push({ date: row.date, column: "coinbase", amount: row.amount, kind: hit ? "automatic" : "unclassified", source: "coinbase" });
    }
  } else {
    const coinbaseAuto = repeatsWeekly(coinbase);
    for (const row of coinbase) {
      deposits.push({
        date: row.date,
        column: "coinbase",
        amount: row.amount,
        kind: coinbaseAuto(row.date, row.amount) ? "automatic" : "unclassified",
        source: "coinbase",
      });
    }
  }

  const empower = await sql<{ flow_date: string; amount: number; label: string }>(
    `select flow_date::text as flow_date, amount, coalesce(flow_type, '') || ' ' || coalesce(notes, '') as label
     from cash_flows
     where flow_date >= $1::date and flow_date <= $2::date
       and (institution ilike '%empower%' or account_name ilike '%empower%'
         or account_id in (select account_id from accounts where institution ilike '%empower%' or account_name ilike '%empower%'))`,
    [`${year}-01-01`, `${year}-12-31`],
  );
  let stored401k = 0;
  for (const row of empower) {
    if (/dividend|interest|fee|rollover/i.test(row.label)) continue;
    if (!/(contribution|payroll|deferral|employee|employer|match)/i.test(row.label) && Math.abs(Math.abs(row.amount) - 1426.25) >= 0.02) continue;
    const amount = round2(Math.abs(row.amount));
    stored401k = round2(stored401k + amount);
    deposits.push({ date: row.flow_date.slice(0, 10), column: "401k", amount, kind: "automatic", source: "empower" });
  }

  const manual = await sql<{ entry_id: string; account: "roth_ira" | "401k" | "other"; year: number; month: number | null; amount: number; automatic: boolean; note: string | null; spread_from: number | null; spread_to: number | null; is_seed: boolean }>(
    "select entry_id, account, year, month, amount, automatic, note, spread_from, spread_to, is_seed from investing_manual where year = $1 order by account, month nulls last",
    [year],
  );
  let unallocated = 0;
  for (const row of manual) {
    if (row.is_seed && row.account === "401k" && stored401k > 0) continue;
    const kind: Kind = row.automatic ? "automatic" : "manual";
    const column: Column = row.account;
    if (row.month) {
      deposits.push({ date: `${year}-${String(row.month).padStart(2, "0")}-01`, column, amount: Number(row.amount), kind, source: row.entry_id });
    } else if (row.spread_from && row.spread_to && row.spread_to >= row.spread_from) {
      const months = row.spread_to - row.spread_from + 1;
      const each = round2(Number(row.amount) / months);
      for (let month = row.spread_from; month <= row.spread_to; month++) {
        const amount = month === row.spread_to ? round2(Number(row.amount) - each * (months - 1)) : each;
        deposits.push({ date: `${year}-${String(month).padStart(2, "0")}-01`, column: "401k", amount, kind, source: row.entry_id });
      }
    } else {
      unallocated = round2(unallocated + Number(row.amount));
      deposits.push({ date: `${year}-01-01`, column, amount: 0, kind, source: row.entry_id });
    }
  }

  const months = Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    const cells = Object.fromEntries(COLUMNS.map((column) => [column, 0])) as Record<(typeof COLUMNS)[number], number>;
    let other = 0;
    let automatic = 0;
    let manualTotal = 0;
    let unclassified = 0;
    for (const deposit of deposits) {
      if (!deposit.date.startsWith(month) || deposit.amount === 0) continue;
      if (deposit.column === "other") other = round2(other + deposit.amount);
      else cells[deposit.column] = round2(cells[deposit.column] + deposit.amount);
      if (deposit.kind === "automatic") automatic += deposit.amount;
      else if (deposit.kind === "manual") manualTotal += deposit.amount;
      else unclassified += deposit.amount;
    }
    const total = round2(COLUMNS.reduce((sum, column) => sum + cells[column], 0) + other);
    return { month, ...cells, other, total, automatic: round2(automatic), manual: round2(manualTotal), unclassified: round2(unclassified) };
  });

  const placed = round2(months.reduce((sum, row) => sum + row.total, 0));
  const total = round2(placed + unallocated);
  const automatic = round2(deposits.filter((d) => d.kind === "automatic").reduce((sum, d) => sum + d.amount, 0));
  const manualTotal = round2(deposits.filter((d) => d.kind === "manual").reduce((sum, d) => sum + d.amount, 0) + unallocated);
  const unclassified = round2(deposits.filter((d) => d.kind === "unclassified").reduce((sum, d) => sum + d.amount, 0));
  const elapsed = year < Number(today.slice(0, 4)) ? 12 : year > Number(today.slice(0, 4)) ? 0 : Number(today.slice(5, 7));
  const biggest = months.reduce((best, row) => (row.total > best.total ? row : best), months[0]);
  const byPlatform = COLUMNS.map((column) => ({
    column,
    label: LABELS[column],
    total: round2(months.reduce((sum, row) => sum + row[column], 0) + (column === "roth_ira" ? unallocated : 0)),
    automatic: round2(deposits.filter((d) => d.column === column && d.kind === "automatic").reduce((sum, d) => sum + d.amount, 0)),
    manual: round2(deposits.filter((d) => d.column === column && d.kind === "manual").reduce((sum, d) => sum + d.amount, 0) + (column === "roth_ira" ? unallocated : 0)),
    unclassified: round2(deposits.filter((d) => d.column === column && d.kind === "unclassified").reduce((sum, d) => sum + d.amount, 0)),
  }));

  return {
    year,
    as_of: today,
    totals: {
      invested: total,
      automatic,
      manual: manualTotal,
      unclassified,
      automatic_share: total > 0 ? automatic / total : null,
      average_per_month: elapsed > 0 ? round2(total / elapsed) : null,
      biggest_month: biggest.total > 0 ? biggest.month : null,
      biggest_month_amount: biggest.total,
      unallocated_roth: unallocated,
    },
    by_platform: byPlatform,
    by_month: months,
    manual,
    flags: [
      "Roth IRA seed may overlap Robinhood transfers.",
      stored401k > 0 ? "Stored 401(k) payroll rows replaced the 401(k) seed." : "401(k) seed is spread evenly from July through December.",
    ],
  };
}

export async function saveManualContribution(input: {
  entry_id?: string;
  account: "roth_ira" | "401k" | "other";
  year: number;
  month?: number | null;
  amount: number;
  automatic: boolean;
  note?: string | null;
}) {
  if (!["roth_ira", "401k", "other"].includes(input.account)) throw badRequest("account must be roth_ira, 401k, or other");
  if (!(input.amount > 0)) throw badRequest("amount must be positive");
  if (input.month != null && (input.month < 1 || input.month > 12)) throw badRequest("month must be 1 to 12");
  const entryId = input.entry_id ?? newId("inv");
  if (input.entry_id) {
    const [existing] = await sql("select entry_id from investing_manual where entry_id = $1", [input.entry_id]);
    if (!existing) throw notFound("Contribution");
  }
  await sql(
    `insert into investing_manual (entry_id, account, year, month, amount, automatic, note, is_seed)
     values ($1, $2, $3, $4, $5, $6, $7, false)
     on conflict (entry_id) do update set account = excluded.account, year = excluded.year, month = excluded.month,
       amount = excluded.amount, automatic = excluded.automatic, note = excluded.note, spread_from = null, spread_to = null, updated_at = now()`,
    [entryId, input.account, input.year, input.month ?? null, input.amount, input.automatic, input.note ?? null],
  );
  return getInvestingContributions(input.year);
}
