import { diffDays } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, round2 } from "./settings";

export type CapitalDestination = { destination_id: string; label: string; patterns: string[]; sort: number };

type Flow = { date: string; destination_id: string; amount: number; source: "bank" | "portfolio" };

const CAVEATS = [
  "History starts at the first stored transaction, so earlier contributions are missing.",
  "Transfers between your own accounts can look like contributions or withdrawals.",
  "401(k) payroll deposits that never pass through the bank are included only when Empower cash flows are stored.",
];

function xirr(flows: { date: string; amount: number }[]) {
  if (flows.length < 2) return null;
  const hasNeg = flows.some((f) => f.amount < 0);
  const hasPos = flows.some((f) => f.amount > 0);
  if (!hasNeg || !hasPos) return null;
  const start = flows.reduce((min, f) => (f.date < min ? f.date : min), flows[0].date);
  const years = (date: string) => diffDays(start, date) / 365;
  let rate = 0.1;
  for (let i = 0; i < 40; i++) {
    let value = 0;
    let deriv = 0;
    for (const flow of flows) {
      const t = years(flow.date);
      const base = Math.pow(1 + rate, t);
      value += flow.amount / base;
      if (t !== 0) deriv -= (t * flow.amount) / (base * (1 + rate));
    }
    if (Math.abs(deriv) < 1e-9) break;
    const next = rate - value / deriv;
    if (!Number.isFinite(next) || next <= -0.99) return null;
    if (Math.abs(next - rate) < 1e-7) return round2(next * 10000) / 10000;
    rate = next;
  }
  return Number.isFinite(rate) ? Math.round(rate * 10000) / 10000 : null;
}

function matches(text: string, patterns: string[]) {
  const hay = text.toLowerCase();
  return patterns.some((pattern) => hay.includes(pattern.toLowerCase()));
}

export async function listDestinations() {
  return sql<CapitalDestination>("select destination_id, label, patterns, sort from capital_destinations order by sort, destination_id");
}

export async function addDestination(input: { destination_id: string; label: string; patterns: string[] }) {
  if (!/^[a-z0-9-]{1,40}$/.test(input.destination_id)) throw badRequest("destination_id must be lowercase letters, numbers, or hyphens");
  if (input.patterns.length === 0) throw badRequest("Add at least one pattern");
  await sql(
    `insert into capital_destinations (destination_id, label, patterns)
     values ($1, $2, $3)
     on conflict (destination_id) do update set label = excluded.label, patterns = excluded.patterns`,
    [input.destination_id, input.label, input.patterns],
  );
  return (await listDestinations()).find((row) => row.destination_id === input.destination_id);
}

export async function setCapitalOverride(transactionId: string, input: { destination_id?: string | null; treat_as: "capital" | "spending" }) {
  const [txn] = await sql<{ transaction_id: string }>("select transaction_id from transactions where transaction_id = $1", [transactionId]);
  if (!txn) throw notFound("Transaction");
  if (input.treat_as === "capital") {
    if (!input.destination_id) throw badRequest("Pick a destination");
    const [dest] = await sql("select destination_id from capital_destinations where destination_id = $1", [input.destination_id]);
    if (!dest) throw notFound("Destination");
  }
  await sql(
    `insert into capital_overrides (transaction_id, destination_id, treat_as)
     values ($1, $2, $3)
     on conflict (transaction_id) do update set destination_id = excluded.destination_id, treat_as = excluded.treat_as, updated_at = now()`,
    [transactionId, input.treat_as === "capital" ? input.destination_id : null, input.treat_as],
  );
  return getCapitalFlows();
}

export async function getCapitalFlows() {
  const today = await getToday();
  const destinations = await listDestinations();
  const [start] = await sql<{ start: string | null }>("select min(txn_date)::text as start from transactions");
  const accounts = await listAccounts({ include_inactive: true });
  const bankIds = new Set(accounts.filter((a) => a.kind === "cash" || a.kind === "credit").map((a) => a.account_id));

  const rows = await sql<{
    transaction_id: string; account_id: string; txn_date: string; merchant: string; amount: number; destination_id: string | null; category_kind: string;
  }>(
    `select t.transaction_id, t.account_id, t.txn_date::text as txn_date, t.merchant, t.amount,
            capital_destination(t.merchant, t.merchant_raw, t.transaction_id) as destination_id,
            coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end) as category_kind
     from transactions t
     left join categories c on c.category_id = t.category_id
     where not t.excluded`,
  );

  const empowerFlows = await sql<{ flow_date: string; amount: number; flow_type: string | null }>(
    `select flow_date::text as flow_date, amount, flow_type from cash_flows
     where flow_date is not null
       and (institution ilike '%empower%' or account_name ilike '%empower%' or account_id in (
         select account_id from accounts where institution ilike '%empower%' or account_name ilike '%empower%'
       ))
       and (
         lower(coalesce(flow_type, '')) similar to '%(contribution|deposit|payroll|transfer|withdrawal)%'
       )`,
  );

  const flows: Flow[] = [];
  for (const row of rows) {
    if (!row.destination_id || !bankIds.has(row.account_id)) continue;
    if (row.destination_id === "empower" && empowerFlows.length > 0) continue;
    flows.push({ date: row.txn_date, destination_id: row.destination_id, amount: row.amount, source: "bank" });
  }
  for (const flow of empowerFlows) {
    // Portfolio cash flows are signed as money into the account.
    flows.push({
      date: flow.flow_date.slice(0, 10),
      destination_id: "empower",
      amount: flow.amount >= 0 ? -Math.abs(flow.amount) : Math.abs(flow.amount),
      source: "portfolio",
    });
  }

  const unmappedMap = new Map<string, { merchant: string; count: number; amount: number; transaction_id: string }>();
  for (const row of rows) {
    if (row.destination_id || row.category_kind !== "transfer" || !bankIds.has(row.account_id)) continue;
    const key = row.merchant.trim() || "Unknown";
    const current = unmappedMap.get(key) ?? { merchant: key, count: 0, amount: 0, transaction_id: row.transaction_id };
    current.count += 1;
    current.amount = round2(current.amount + row.amount);
    unmappedMap.set(key, current);
  }

  const byPlatform = destinations.map((dest) => {
    const mine = flows.filter((flow) => flow.destination_id === dest.destination_id);
    const contributions = round2(mine.filter((f) => f.amount < 0).reduce((sum, f) => sum - f.amount, 0));
    const withdrawals = round2(mine.filter((f) => f.amount > 0).reduce((sum, f) => sum + f.amount, 0));
    const net = round2(contributions - withdrawals);
    const value = round2(accounts
      .filter((a) => a.active && a.include_in_net_worth && matches(`${a.institution ?? ""} ${a.account_name ?? ""} ${a.name}`, dest.patterns))
      .reduce((sum, a) => sum + a.balance, 0));
    const gain = round2(value - net);
    const months = new Map<string, { contributions: number; withdrawals: number }>();
    for (const flow of mine) {
      const month = flow.date.slice(0, 7);
      const bucket = months.get(month) ?? { contributions: 0, withdrawals: 0 };
      if (flow.amount < 0) bucket.contributions += -flow.amount;
      else bucket.withdrawals += flow.amount;
      months.set(month, bucket);
    }
    const xirrFlows = mine.map((flow) => ({ date: flow.date, amount: flow.amount }));
    if (value !== 0) xirrFlows.push({ date: today, amount: value });
    return {
      destination_id: dest.destination_id,
      label: dest.label,
      contributions,
      withdrawals,
      net_contributed: net,
      current_value: value,
      gain,
      gain_pct: net !== 0 ? gain / Math.abs(net) : null,
      xirr: xirr(xirrFlows),
      months: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, bucket]) => ({
        month,
        contributions: round2(bucket.contributions),
        withdrawals: round2(bucket.withdrawals),
        net: round2(bucket.contributions - bucket.withdrawals),
      })),
    };
  }).filter((row) => row.contributions || row.withdrawals || row.current_value);

  const monthKeys = [...new Set(byPlatform.flatMap((row) => row.months.map((m) => m.month)))].sort();
  const by_month = monthKeys.map((month) => ({
    month,
    platforms: byPlatform.map((row) => {
      const found = row.months.find((m) => m.month === month);
      return { destination_id: row.destination_id, label: row.label, net: found?.net ?? 0, contributions: found?.contributions ?? 0, withdrawals: found?.withdrawals ?? 0 };
    }).filter((row) => row.contributions || row.withdrawals),
  }));

  const contributions = round2(byPlatform.reduce((sum, row) => sum + row.contributions, 0));
  const withdrawals = round2(byPlatform.reduce((sum, row) => sum + row.withdrawals, 0));
  const net = round2(contributions - withdrawals);
  const value = round2(byPlatform.reduce((sum, row) => sum + row.current_value, 0));
  const allFlows = flows.map((flow) => ({ date: flow.date, amount: flow.amount }));
  if (value !== 0) allFlows.push({ date: today, amount: value });

  return {
    data_start: start?.start ?? null,
    as_of: today,
    totals: {
      contributions,
      withdrawals,
      net_contributed: net,
      current_value: value,
      gain: round2(value - net),
      gain_pct: net !== 0 ? (value - net) / Math.abs(net) : null,
      xirr: xirr(allFlows),
    },
    by_platform: byPlatform,
    by_month,
    unmapped: [...unmappedMap.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    destinations,
    caveats: CAVEATS,
  };
}
