import { diffDays } from "@/lib/dates";
import { listAccounts, type Account } from "./accounts";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { realizedGain } from "./investments";
import { getToday, round2 } from "./settings";

export type CapitalDestination = { destination_id: string; label: string; patterns: string[]; sort: number };

type Flow = { date: string; destination_id: string; amount: number; source: "bank" | "portfolio" | "opening" };

const CAVEATS = [
  "A platform that already held money before the first stored transaction uses that opening value. Without it, the return is versus cost basis and history is incomplete.",
  "The Empower rollover from Betterment counts as an opening transfer-in, not new capital.",
  "Internal cash transfers and card payments are left out of spending and capital.",
];

const CASH_SAVINGS = ["marcus", "goldman sachs", "capital one", "barclays"];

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
    if (Math.abs(next - rate) < 1e-7) return Math.round(next * 10000) / 10000;
    rate = next;
  }
  return Number.isFinite(rate) ? Math.round(rate * 10000) / 10000 : null;
}

function matches(text: string, patterns: string[]) {
  const hay = text.toLowerCase();
  return patterns.some((pattern) => hay.includes(pattern.toLowerCase()));
}

function accountText(account: Account) {
  return `${account.institution ?? ""} ${account.account_name ?? ""} ${account.name} ${account.last4 ?? ""}`;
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

async function openingValue(accountIds: string[], dataStart: string) {
  if (accountIds.length === 0) return null;
  const balances = await sql<{ account_id: string; balance_date: string; balance: number }>(
    `select account_id, balance_date::text as balance_date, balance from balance_history
     where account_id = any($1::varchar[]) order by balance_date`,
    [accountIds],
  );
  const snaps = await sql<{ account_id: string; snapshot_date: string; value: number }>(
    `select account_id, snapshot_date::text as snapshot_date, coalesce(sum(value_usd), 0) as value
     from positions_snapshots where account_id = any($1::varchar[])
     group by account_id, snapshot_date order by snapshot_date`,
    [accountIds],
  );
  let total = 0;
  let known = 0;
  for (const id of accountIds) {
    const points = [
      ...balances.filter((row) => row.account_id === id).map((row) => ({ date: row.balance_date, value: row.balance })),
      ...snaps.filter((row) => row.account_id === id).map((row) => ({ date: row.snapshot_date, value: row.value })),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const onOrBefore = [...points].reverse().find((point) => point.date <= dataStart);
    const near = points.find((point) => point.date >= dataStart && diffDays(dataStart, point.date) <= 14);
    const picked = onOrBefore ?? near;
    if (!picked) continue;
    known += 1;
    total += picked.value;
  }
  return known === accountIds.length ? round2(total) : null;
}

function isCashPosition(asset: string | null, name: string | null) {
  const text = `${asset ?? ""} ${name ?? ""}`.toLowerCase();
  return /^(cash|usd|cur:usd)\b/.test((asset ?? "").toLowerCase()) || text.includes("cash") || text.includes("money market");
}

async function platformCost(accountIds: string[], patterns: string[]) {
  if (accountIds.length === 0 && patterns.length === 0) {
    return { cost: null as number | null, covered_value: 0, coverage: null as number | null, realized: 0 };
  }
  const rows = await sql<{ account_id: string | null; asset: string | null; asset_name: string | null; value: number; cost_basis: number | null; institution: string | null; account_name: string | null }>(
    `with latest as (select account_id, max(snapshot_date) as d from positions_snapshots group by account_id)
     select p.account_id, p.asset, p.asset_name, coalesce(p.value_usd, 0) as value, p.cost_basis_usd as cost_basis,
            coalesce(a.institution, p.institution) as institution, coalesce(a.account_name, p.account_name) as account_name
     from positions_snapshots p
     join latest l on l.account_id is not distinct from p.account_id and l.d = p.snapshot_date
     left join accounts a on a.account_id = p.account_id
     where coalesce(a.active, true)`,
  );
  const held = rows.filter((row) => (row.account_id && accountIds.includes(row.account_id)) || matches(`${row.institution ?? ""} ${row.account_name ?? ""}`, patterns));
  let cost = 0;
  let covered = 0;
  let total = 0;
  let known = 0;
  for (const row of held) {
    total += row.value;
    const basis = row.cost_basis ?? (isCashPosition(row.asset, row.asset_name) ? row.value : null);
    if (basis == null) continue;
    known += 1;
    cost += basis;
    covered += row.value;
  }
  let realized = 0;
  for (const id of accountIds) realized += (await realizedGain(id)).realized;
  return {
    cost: known === 0 ? null : round2(cost),
    covered_value: round2(covered),
    coverage: total > 0 ? covered / total : null,
    realized: round2(realized),
  };
}

function isRollover(text: string, date: string, amount: number) {
  const hay = text.toLowerCase();
  return hay.includes("rollover") || (date === "2026-10-23" && Math.abs(Math.abs(amount) - 85659.75) < 0.02);
}

export async function getCapitalFlows() {
  const today = await getToday();
  const destinations = await listDestinations();
  const [start] = await sql<{ start: string | null }>("select min(txn_date)::text as start from transactions");
  const dataStart = start?.start ?? today;
  const accounts = await listAccounts({ include_inactive: true });
  const bankIds = new Set(accounts.filter((a) => a.kind === "cash" || a.kind === "credit").map((a) => a.account_id));

  const rows = await sql<{
    transaction_id: string; account_id: string; txn_date: string; merchant: string; merchant_raw: string | null;
    amount: number; destination_id: string | null; flow_class: string | null; category_kind: string; category_id: string | null;
  }>(
    `select t.transaction_id, t.account_id, t.txn_date::text as txn_date, t.merchant, t.merchant_raw, t.amount,
            capital_destination(t.merchant, t.merchant_raw, t.transaction_id) as destination_id,
            flow_class(t.merchant, t.merchant_raw) as flow_class,
            coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end) as category_kind,
            t.category_id
     from transactions t
     left join categories c on c.category_id = t.category_id
     where not t.excluded`,
  );

  const empowerIds = accounts.filter((a) => matches(accountText(a), ["empower"])).map((a) => a.account_id);
  const empowerRows = await sql<{ flow_date: string; amount: number; label: string; kind: string }>(
    `select flow_date::text as flow_date, amount, coalesce(flow_type, '') || ' ' || coalesce(notes, '') as label, 'cash' as kind
     from cash_flows
     where flow_date is not null and (
       account_id = any($1::varchar[]) or institution ilike '%empower%' or account_name ilike '%empower%'
     )
     union all
     select trade_date::text, coalesce(notional_usd, 0), coalesce(side, '') || ' ' || coalesce(raw_type, ''), 'trade'
     from trades
     where trade_date is not null and (
       account_id = any($1::varchar[]) or institution ilike '%empower%' or account_name ilike '%empower%'
     )
     union all
     select t.txn_date::text, t.amount, coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, ''), 'txn'
     from transactions t
     join accounts a on a.account_id = t.account_id
     where not t.excluded and (
       t.account_id = any($1::varchar[]) or a.institution ilike '%empower%' or a.account_name ilike '%empower%'
     )`,
    [empowerIds],
  );

  const flows: Flow[] = [];
  let empowerRollover = 0;
  let empowerRolloverDate = "";
  const empowerFlows: Flow[] = [];
  const seenEmpower = new Set<string>();
  for (const row of empowerRows) {
    const date = row.flow_date.slice(0, 10);
    const key = `${date}|${round2(row.amount)}`;
    if (seenEmpower.has(key)) continue;
    if (/dividend|interest|fee/i.test(row.label) && !/rollover|contribution|payroll/i.test(row.label)) continue;
    if (row.kind === "trade" && /buy|sell/i.test(row.label) && !/rollover|contribution|payroll/i.test(row.label)) continue;
    if (isRollover(row.label, date, row.amount)) {
      seenEmpower.add(key);
      empowerRollover = round2(empowerRollover + Math.abs(row.amount));
      if (!empowerRolloverDate || date < empowerRolloverDate) empowerRolloverDate = date;
      continue;
    }
    const payrollAmount = Math.abs(Math.abs(row.amount) - 1426.25) < 0.02;
    const labeled = /(contribution|payroll|deferral|deposit|withdrawal|employee|employer|match)/i.test(row.label);
    if (!payrollAmount && !labeled && row.kind !== "cash") continue;
    if (row.kind === "cash" && !payrollAmount && !labeled && /dividend|interest|fee/i.test(row.label)) continue;
    seenEmpower.add(key);
    empowerFlows.push({
      date,
      destination_id: "empower",
      amount: row.amount >= 0 ? -Math.abs(row.amount) : Math.abs(row.amount),
      source: "portfolio",
    });
  }
  const empowerPortfolio = empowerFlows.length > 0 || empowerRollover > 0;
  for (const row of rows) {
    if (!row.destination_id || !bankIds.has(row.account_id)) continue;
    if (row.destination_id === "empower" && empowerPortfolio) continue;
    flows.push({ date: row.txn_date, destination_id: row.destination_id, amount: row.amount, source: "bank" });
  }
  flows.push(...empowerFlows);

  const unmappedMap = new Map<string, { merchant: string; count: number; amount: number; transaction_id: string }>();
  for (const row of rows) {
    if (row.destination_id || row.flow_class || row.category_id === "card-payment" || row.category_kind !== "transfer" || !bankIds.has(row.account_id)) continue;
    const key = row.merchant.trim() || "Unknown";
    const current = unmappedMap.get(key) ?? { merchant: key, count: 0, amount: 0, transaction_id: row.transaction_id };
    current.count += 1;
    current.amount = round2(current.amount + row.amount);
    unmappedMap.set(key, current);
  }

  const byPlatform: {
    destination_id: string;
    label: string;
    contributions: number;
    withdrawals: number;
    opening_balance: number | null;
    opening_transfer: number;
    net_contributed: number;
    current_value: number;
    cost_basis: number | null;
    cost_coverage: number | null;
    realized_gain: number;
    gain: number | null;
    gain_pct: number | null;
    return_basis: "cost_basis" | "contributions";
    return_label: string;
    history_incomplete: boolean;
    xirr: number | null;
    months: { month: string; contributions: number; withdrawals: number; net: number }[];
  }[] = [];
  for (const dest of destinations) {
    const platformAccounts = accounts.filter((a) => a.active && a.include_in_net_worth && matches(accountText(a), dest.patterns));
    const accountIds = platformAccounts.map((a) => a.account_id);
    const mine = flows.filter((flow) => flow.destination_id === dest.destination_id);
    const contributions = round2(mine.filter((f) => f.amount < 0).reduce((sum, f) => sum - f.amount, 0));
    const withdrawals = round2(mine.filter((f) => f.amount > 0).reduce((sum, f) => sum + f.amount, 0));
    const value = round2(platformAccounts.reduce((sum, a) => sum + a.balance, 0));
    const opening = await openingValue(accountIds, dataStart);
    const rollover = dest.destination_id === "empower" ? empowerRollover : 0;
    const openingAmount = round2((opening ?? 0) + rollover);
    const net = round2(openingAmount + contributions - withdrawals);
    const cost = await platformCost(accountIds, dest.patterns);
    const historyIncomplete = opening == null;
    const gain = historyIncomplete
      ? (cost.cost == null ? null : round2(cost.covered_value - cost.cost + cost.realized))
      : round2(value - net);
    const basis = historyIncomplete ? (cost.cost ?? null) : net;
    const xirrFlows = [
      ...(opening && opening > 0 ? [{ date: dataStart, amount: -opening }] : []),
      ...(rollover > 0 ? [{ date: empowerRolloverDate || dataStart, amount: -rollover }] : []),
      ...mine.map((flow) => ({ date: flow.date, amount: flow.amount })),
    ];
    if (value !== 0) xirrFlows.push({ date: today, amount: value });
    const months = new Map<string, { contributions: number; withdrawals: number }>();
    for (const flow of mine) {
      const month = flow.date.slice(0, 7);
      const bucket = months.get(month) ?? { contributions: 0, withdrawals: 0 };
      if (flow.amount < 0) bucket.contributions += -flow.amount;
      else bucket.withdrawals += flow.amount;
      months.set(month, bucket);
    }
    if (!contributions && !withdrawals && !value && !openingAmount) continue;
    byPlatform.push({
      destination_id: dest.destination_id,
      label: dest.label,
      contributions,
      withdrawals,
      opening_balance: opening,
      opening_transfer: rollover,
      net_contributed: historyIncomplete ? round2(contributions - withdrawals) : net,
      current_value: value,
      cost_basis: cost.cost,
      cost_coverage: cost.coverage,
      realized_gain: cost.realized,
      gain,
      gain_pct: gain == null || !basis ? null : gain / Math.abs(basis),
      return_basis: historyIncomplete ? "cost_basis" : "contributions",
      return_label: historyIncomplete ? "vs cost basis" : "vs contributions",
      history_incomplete: historyIncomplete,
      xirr: historyIncomplete ? null : xirr(xirrFlows),
      months: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, bucket]) => ({
        month,
        contributions: round2(bucket.contributions),
        withdrawals: round2(bucket.withdrawals),
        net: round2(bucket.contributions - bucket.withdrawals),
      })),
    });
  }

  const monthKeys = [...new Set(byPlatform.flatMap((row) => row.months.map((m) => m.month)))].sort();
  const variantByMonth = new Map<string, number>();
  for (const row of rows) {
    if (row.flow_class !== "variant" || row.amount <= 0) continue;
    const month = row.txn_date.slice(0, 7);
    variantByMonth.set(month, round2((variantByMonth.get(month) ?? 0) + row.amount));
  }
  const by_month = [...new Set([...monthKeys, ...variantByMonth.keys()])].sort().map((month) => ({
    month,
    variant_in: variantByMonth.get(month) ?? 0,
    platforms: byPlatform.map((row) => {
      const found = row.months.find((m) => m.month === month);
      return { destination_id: row.destination_id, label: row.label, net: found?.net ?? 0, contributions: found?.contributions ?? 0, withdrawals: found?.withdrawals ?? 0 };
    }).filter((row) => row.contributions || row.withdrawals),
  }));

  const contributions = round2(byPlatform.reduce((sum, row) => sum + row.contributions, 0));
  const withdrawals = round2(byPlatform.reduce((sum, row) => sum + row.withdrawals, 0));
  const openingTotal = round2(byPlatform.reduce((sum, row) => sum + (row.opening_balance ?? 0) + row.opening_transfer, 0));
  const value = round2(byPlatform.reduce((sum, row) => sum + row.current_value, 0));
  const incomplete = byPlatform.some((row) => row.history_incomplete && row.current_value);
  const costTotal = byPlatform.some((row) => row.cost_basis != null)
    ? round2(byPlatform.reduce((sum, row) => sum + (row.cost_basis ?? 0), 0))
    : null;
  const net = incomplete ? round2(contributions - withdrawals) : round2(openingTotal + contributions - withdrawals);
  const coveredGain = byPlatform.filter((row) => row.history_incomplete && row.gain != null);
  const gain = incomplete
    ? (coveredGain.length === 0 ? null : round2(coveredGain.reduce((sum, row) => sum + (row.gain ?? 0), 0)))
    : round2(value - net);

  const lines = await sql<{ amount: number; line_kind: string; category_id: string | null; category_name: string | null; flow_class: string | null; account_kind: string | null }>(
    `select l.amount, l.line_kind, l.category_id, c.name as category_name, flow_class(t.merchant, t.merchant_raw) as flow_class, p.kind as account_kind
     from transaction_lines l
     join transactions t on t.transaction_id = l.transaction_id
     left join categories c on c.category_id = l.category_id
     left join account_profiles p on p.account_id = l.account_id
     where not l.excluded`,
  );
  const payroll = round2(lines.filter((row) => row.category_id === "paycheck" && row.amount > 0).reduce((sum, row) => sum + row.amount, 0));
  const variant = round2(lines.filter((row) => row.flow_class === "variant" && row.amount > 0).reduce((sum, row) => sum + row.amount, 0));
  const otherIncome = round2(lines.filter((row) => row.line_kind === "income" && row.amount > 0 && row.flow_class !== "variant" && row.category_id !== "paycheck").reduce((sum, row) => sum + row.amount, 0));
  const taxLine = (row: { category_id: string | null; flow_class: string | null }) => row.category_id === "taxes" || row.flow_class === "tax";
  const spendLine = (row: { amount: number; line_kind: string; category_id: string | null; flow_class: string | null; account_kind: string | null }) =>
    row.line_kind === "expense" && row.amount < 0 && !taxLine(row) && row.account_kind !== "investment" && row.account_kind !== "crypto";
  const spending = round2(lines.filter(spendLine).reduce((sum, row) => sum - row.amount, 0));
  const taxes = round2(lines.filter((row) => row.amount < 0 && taxLine(row)).reduce((sum, row) => sum - row.amount, 0));
  const categorySpend = new Map<string, number>();
  for (const row of lines.filter(spendLine)) {
    const name = row.category_name ?? "Uncategorized";
    categorySpend.set(name, round2((categorySpend.get(name) ?? 0) - row.amount));
  }
  const spending_categories = [...categorySpend.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, spent]) => ({ name, spent }));
  const cashAccounts = accounts.filter((a) => a.active && a.kind === "cash" && matches(accountText(a), CASH_SAVINGS));
  let cashChange = 0;
  let cashKnown = cashAccounts.length > 0;
  for (const account of cashAccounts) {
    const open = await openingValue([account.account_id], dataStart);
    if (open == null) cashKnown = false;
    else cashChange += account.balance - open;
  }

  return {
    data_start: start?.start ?? null,
    as_of: today,
    totals: {
      contributions,
      withdrawals,
      opening_balance: openingTotal,
      net_contributed: net,
      current_value: value,
      gain,
      gain_pct: gain == null ? null : gain / Math.abs(incomplete ? (costTotal ?? 0) : net || 1),
      return_basis: incomplete ? "cost_basis" : "contributions",
      return_label: incomplete ? "vs cost basis" : "vs contributions",
      history_incomplete: incomplete,
      xirr: incomplete ? null : xirr([
        ...(openingTotal > 0 ? [{ date: dataStart, amount: -openingTotal }] : []),
        ...flows.map((flow) => ({ date: flow.date, amount: flow.amount })),
        ...(value !== 0 ? [{ date: today, amount: value }] : []),
      ]),
    },
    by_platform: byPlatform,
    by_month,
    unmapped: [...unmappedMap.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    money: {
      income: { payroll, variant, other: otherIncome, total: round2(payroll + variant + otherIncome) },
      spending,
      taxes,
      spending_categories,
      capital: byPlatform.map((row) => ({ destination_id: row.destination_id, label: row.label, net: row.net_contributed })),
      cash_savings_change: cashKnown ? round2(cashChange) : null,
    },
    destinations,
    caveats: [
      ...CAVEATS,
      empowerFlows.length === 0 && empowerRollover === 0
        ? "No Empower payroll contributions or rollover were stored on the Empower account, its cash flows, or its trades."
        : "Empower payroll contributions were read from the Empower account.",
    ],
  };
}
