import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { listRecurring, type RecurringItem } from "./recurring";
import { listReimbursements } from "./reimbursements";
import { newId, round2 } from "./settings";

export type OpportunityStatus = "open" | "done" | "dismissed";
export type Opportunity = {
  opportunity_id: string;
  series_id: string | null;
  title: string;
  detail: string | null;
  est_monthly_savings: number;
  action_url: string | null;
  status: OpportunityStatus;
  source: "manual" | "detected";
  created_at: string;
};

const SERVICE_KINDS: [string, RegExp][] = [
  ["streaming", /netflix|disney|hulu|hbo|max\b|paramount|peacock|apple tv|youtube|prime video/i],
  ["music", /spotify|apple music|tidal|youtube music/i],
  ["cloud storage", /icloud|dropbox|google one|onedrive/i],
  ["news", /daily ledger|new york times|washington post|substack/i],
];

function serviceKind(item: RecurringItem) {
  const text = `${item.name} ${item.merchant_match ?? ""} ${item.category_name ?? ""}`;
  return SERVICE_KINDS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

type Flag = {
  series_id: string;
  kind: "price_increase" | "duplicate" | "annual_cheaper" | "unused" | "reimbursable_due";
  title: string;
  detail: string;
  est_monthly_savings: number;
};

async function firstCharge(seriesId: string) {
  const [row] = await sql<{ amount: number }>(
    "select abs(amount) as amount from transactions where recurring_id = $1 order by txn_date, transaction_id limit 1",
    [seriesId],
  );
  return row?.amount ?? null;
}

/** Deterministic savings flags for active series. */
export async function detectFlags(): Promise<Flag[]> {
  const items = (await listRecurring()).filter((i) => i.state === "active" && i.item_type !== "income");
  const due = (await listReimbursements("due")).items;
  const flags: Flag[] = [];
  for (const item of items) {
    const first = await firstCharge(item.recurring_id);
    const current = item.last_paid_amount ?? item.amount;
    if (first != null && current - first >= 0.5) {
      flags.push({
        series_id: item.recurring_id,
        kind: "price_increase",
        title: `${item.name} costs more than the first charge`,
        detail: `First charge ${first.toFixed(2)}, latest ${current.toFixed(2)}.`,
        est_monthly_savings: round2(((current - first) * (item.cadence === "annual" ? 1 : 12)) / 12),
      });
    }
    if (item.unused) {
      flags.push({
        series_id: item.recurring_id,
        kind: "unused",
        title: `${item.name} is marked unused`,
        detail: "Canceling it would drop the full recurring amount.",
        est_monthly_savings: item.monthly_amount,
      });
    }
    const outstanding = due.filter((r) => r.recurring_id === item.recurring_id);
    if (item.reimbursable && outstanding.length) {
      flags.push({
        series_id: item.recurring_id,
        kind: "reimbursable_due",
        title: `${item.name} has charges not submitted`,
        detail: `${outstanding.length} reimbursable ${outstanding.length === 1 ? "charge is" : "charges are"} still due.`,
        est_monthly_savings: item.monthly_amount,
      });
    }
  }

  const byKind = new Map<string, RecurringItem[]>();
  for (const item of items.filter((i) => i.item_type === "subscription")) {
    const kind = serviceKind(item);
    if (!kind) continue;
    byKind.set(kind, [...(byKind.get(kind) ?? []), item]);
  }
  for (const [kind, group] of byKind) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.monthly_amount - b.monthly_amount);
    const keep = sorted[0];
    for (const extra of sorted.slice(1)) {
      flags.push({
        series_id: extra.recurring_id,
        kind: "duplicate",
        title: `${extra.name} overlaps ${keep.name}`,
        detail: `Both are active ${kind} services.`,
        est_monthly_savings: extra.monthly_amount,
      });
    }
  }

  for (const monthly of items.filter((i) => i.cadence === "monthly")) {
    const annual = items.find((i) =>
      i.cadence === "annual"
      && i.recurring_id !== monthly.recurring_id
      && (i.merchant_match && monthly.merchant_match && i.merchant_match === monthly.merchant_match
        || i.name.toLowerCase() === monthly.name.toLowerCase()),
    );
    if (annual && annual.monthly_amount + 0.5 < monthly.monthly_amount) {
      flags.push({
        series_id: monthly.recurring_id,
        kind: "annual_cheaper",
        title: `${monthly.name} is cheaper billed annually`,
        detail: `Annual works out to ${annual.monthly_amount.toFixed(2)} a month versus ${monthly.monthly_amount.toFixed(2)}.`,
        est_monthly_savings: round2(monthly.monthly_amount - annual.monthly_amount),
      });
    }
  }
  return flags;
}

async function syncDetectedFlags() {
  const flags = await detectFlags();
  const keep = new Set(flags.map((f) => `flag:${f.series_id}:${f.kind}`));
  for (const flag of flags) {
    const id = `flag:${flag.series_id}:${flag.kind}`;
    await sql(
      `insert into opportunities (opportunity_id, series_id, title, detail, est_monthly_savings, status, source)
       values ($1, $2, $3, $4, $5, 'open', 'detected')
       on conflict (opportunity_id) do update set title = excluded.title, detail = excluded.detail,
         est_monthly_savings = excluded.est_monthly_savings, series_id = excluded.series_id
       where opportunities.status = 'open'`,
      [id, flag.series_id, flag.title, flag.detail, flag.est_monthly_savings],
    );
  }
  const stale = await sql<{ opportunity_id: string }>(
    "select opportunity_id from opportunities where source = 'detected' and status = 'open'",
  );
  for (const row of stale) {
    if (!keep.has(row.opportunity_id)) {
      await sql("update opportunities set status = 'done' where opportunity_id = $1 and source = 'detected'", [row.opportunity_id]);
    }
  }
}

export async function listOpportunities(status?: OpportunityStatus) {
  await syncDetectedFlags();
  const items = await sql<Opportunity>(
    `select opportunity_id, series_id, title, detail, est_monthly_savings, action_url, status, source, created_at::text as created_at
     from opportunities where $1::text is null or status = $1
     order by est_monthly_savings desc, created_at desc`,
    [status ?? null],
  );
  const open = items.filter((i) => i.status === "open");
  const monthly = round2(open.reduce((s, i) => s + Number(i.est_monthly_savings), 0));
  return {
    status: status ?? "all",
    items,
    totals: { monthly, annual: round2(monthly * 12), open: open.length },
  };
}

export async function createOpportunity(input: {
  series_id?: string | null;
  title: string;
  detail?: string | null;
  est_monthly_savings?: number;
  action_url?: string | null;
  status?: OpportunityStatus;
}) {
  if (!input.title?.trim()) throw badRequest("An opportunity needs a title");
  if (input.series_id) {
    const [series] = await sql("select 1 from recurring_items where recurring_id = $1", [input.series_id]);
    if (!series) throw notFound("Recurring item");
  }
  const id = newId("opp");
  await sql(
    `insert into opportunities (opportunity_id, series_id, title, detail, est_monthly_savings, action_url, status, source)
     values ($1, $2, $3, $4, $5, $6, $7, 'manual')`,
    [id, input.series_id ?? null, input.title.trim(), input.detail ?? null, input.est_monthly_savings ?? 0, input.action_url ?? null, input.status ?? "open"],
  );
  return (await listOpportunities()).items.find((i) => i.opportunity_id === id);
}

export async function patchOpportunity(id: string, input: {
  title?: string;
  detail?: string | null;
  est_monthly_savings?: number;
  action_url?: string | null;
  status?: OpportunityStatus;
  series_id?: string | null;
}) {
  const [row] = await sql<Opportunity>("select * from opportunities where opportunity_id = $1", [id]);
  if (!row) throw notFound("Opportunity");
  await sql(
    `update opportunities set title = coalesce($2, title), detail = coalesce($3, detail),
       est_monthly_savings = coalesce($4, est_monthly_savings), action_url = coalesce($5, action_url),
       status = coalesce($6, status), series_id = coalesce($7, series_id)
     where opportunity_id = $1`,
    [id, input.title ?? null, input.detail ?? null, input.est_monthly_savings ?? null, input.action_url ?? null, input.status ?? null, input.series_id ?? null],
  );
  return (await listOpportunities()).items.find((i) => i.opportunity_id === id);
}
