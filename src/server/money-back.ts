import { addDays, diffDays } from "@/lib/dates";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { createGrokSavings } from "./grok-savings";
import { getToday, newId, round2, stableHash } from "./settings";

const STATUSES = ["open", "dismissed", "claimed", "recovered"] as const;

function merchantKey(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

type ScanTxn = {
  transaction_id: string;
  account_id: string;
  txn_date: string;
  merchant: string;
  merchant_raw: string | null;
  amount: number;
  notes: string | null;
  recurring_id: string | null;
  category_id: string | null;
  category_name: string | null;
  category_kind: string | null;
  destination_id: string | null;
  flow_class: string | null;
};

const TRANSFER_TEXT = /\b(coinbase|robinhood|fidelity|kraken|venmo|zelle|atm|ventra|wire fee|atm fee|card payment|payment thank you|autopay)\b/i;
const RETURN_BLOCK = /\b(restaurant|food delivery|grocer|subscription|recurring|utilit|transit|ventra|atm|cloud|software|health|medical|pharmacy|doordash|uber eats|grubhub|netflix|spotify)\b/i;
const RETURN_OK = /\b(shopping|clothing|electronics)\b/i;

function haystack(row: ScanTxn) {
  return `${row.merchant} ${row.merchant_raw ?? ""} ${row.category_id ?? ""} ${row.category_name ?? ""}`;
}

function skipDuplicate(row: ScanTxn, ignored: Set<string>) {
  if (Math.abs(row.amount) < 5) return true;
  if (row.category_kind === "transfer" || ["transfer", "card-payment", "investing"].includes(row.category_id ?? "")) return true;
  if (row.destination_id || row.flow_class === "card_payment" || row.flow_class === "internal") return true;
  if (TRANSFER_TEXT.test(haystack(row))) return true;
  return ignored.has(merchantKey(row.merchant));
}

function skipReturn(row: ScanTxn) {
  if (Math.abs(row.amount) < 20) return true;
  if (row.recurring_id) return true;
  if (["restaurants", "coffee", "groceries", "subscriptions", "utilities", "rideshare", "medical", "internet-phone"].includes(row.category_id ?? "")) return true;
  return RETURN_BLOCK.test(haystack(row));
}

async function upsertFinding(row: { finding_id: string; kind: string; merchant: string; amount: number; detail: string; transaction_ids: string[]; due_on?: string | null }) {
  await sql(
    `insert into money_findings (finding_id, kind, merchant, amount, detail, transaction_ids, due_on)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     on conflict (finding_id) do update set merchant = excluded.merchant, amount = excluded.amount, detail = excluded.detail,
       transaction_ids = excluded.transaction_ids, due_on = excluded.due_on, updated_at = now()
     where money_findings.status = 'open'`,
    [row.finding_id, row.kind, row.merchant, row.amount, row.detail, JSON.stringify(row.transaction_ids), row.due_on ?? null],
  );
}

export async function scanMoneyBack() {
  const today = await getToday();
  const txns = await sql<ScanTxn>(
    `select t.transaction_id, t.account_id, t.txn_date::text as txn_date, t.merchant, t.merchant_raw, t.amount, t.notes, t.recurring_id,
            t.category_id, c.name as category_name, c.kind as category_kind,
            capital_destination(t.merchant, t.merchant_raw, t.transaction_id) as destination_id,
            flow_class(t.merchant, t.merchant_raw) as flow_class
     from transactions t left join categories c on c.category_id = t.category_id
     where not t.excluded order by t.txn_date, t.transaction_id`,
  );
  const charges = txns.filter((row) => row.amount < 0);
  const credits = txns.filter((row) => row.amount > 0);
  const ignored = new Set((await sql<{ merchant: string }>("select merchant from duplicate_merchant_rules where never_duplicate")).map((row) => row.merchant));
  const kept = new Set<string>();

  for (let i = 0; i < charges.length; i++) {
    if (skipDuplicate(charges[i], ignored)) continue;
    for (let j = i + 1; j < charges.length; j++) {
      if (diffDays(charges[i].txn_date, charges[j].txn_date) > 2) break;
      if (skipDuplicate(charges[j], ignored)) continue;
      if (charges[i].account_id !== charges[j].account_id) continue;
      if (merchantKey(charges[i].merchant) !== merchantKey(charges[j].merchant)) continue;
      if (Math.abs(charges[i].amount - charges[j].amount) > 0.001) continue;
      const amount = Math.abs(charges[i].amount);
      const refunded = credits.some((credit) =>
        credit.account_id === charges[i].account_id
        && Math.abs(credit.amount - amount) < 0.02
        && diffDays(charges[i].txn_date, credit.txn_date) >= 0
        && diffDays(charges[i].txn_date, credit.txn_date) <= 30,
      );
      if (refunded) continue;
      const ids = [charges[i].transaction_id, charges[j].transaction_id].sort();
      const findingId = `dup-${stableHash(...ids)}`;
      kept.add(findingId);
      await upsertFinding({
        finding_id: findingId,
        kind: "duplicate",
        merchant: charges[i].merchant,
        amount: round2(amount),
        detail: `${charges[i].txn_date} and ${charges[j].txn_date}`,
        transaction_ids: ids,
      });
    }
  }

  const windows = await sql<{ merchant: string; days: number }>("select merchant, days from return_windows");
  for (const charge of charges) {
    if (skipReturn(charge)) continue;
    const key = merchantKey(charge.merchant);
    const listed = windows.find((row) => key.includes(row.merchant));
    const categoryOk = RETURN_OK.test(`${charge.category_id ?? ""} ${charge.category_name ?? ""}`);
    if (!listed && !categoryOk) continue;
    const window = listed ?? { merchant: "default", days: 30 };
    const due = addDays(charge.txn_date, window.days);
    const left = diffDays(today, due);
    if (left < 0 || left > 7) continue;
    const findingId = `ret-${charge.transaction_id}`;
    kept.add(findingId);
    await upsertFinding({
      finding_id: findingId,
      kind: "return_window",
      merchant: charge.merchant,
      amount: round2(Math.abs(charge.amount)),
      detail: `${window.days}-day window closes ${due}`,
      transaction_ids: [charge.transaction_id],
      due_on: due,
    });
  }
  await sql(
    `delete from money_findings where status = 'open' and kind in ('duplicate', 'return_window') and not (finding_id = any($1::text[]))`,
    [[...kept]],
  );

  const marked = await sql<{ refund_id: string; merchant: string; amount: number; marked_on: string; note: string | null }>(
    "select refund_id, merchant, amount, marked_on::text as marked_on, note from expected_refunds",
  );
  const noted = txns.filter((row) => /refund|return/i.test(row.notes ?? "") && row.amount < 0).map((row) => ({
    refund_id: `note-${row.transaction_id}`,
    merchant: row.merchant,
    amount: Math.abs(row.amount),
    marked_on: row.txn_date,
    note: row.notes,
  }));
  for (const row of [...marked, ...noted]) {
    if (diffDays(row.marked_on, today) < 14) continue;
    const matched = credits.some((credit) => merchantKey(credit.merchant) === merchantKey(row.merchant) && Math.abs(credit.amount - Number(row.amount)) < 0.02 && credit.txn_date >= row.marked_on);
    if (matched) continue;
    await upsertFinding({
      finding_id: `ref-${row.refund_id}`,
      kind: "refund",
      merchant: row.merchant,
      amount: round2(Number(row.amount)),
      detail: row.note ?? "Expected refund not received",
      transaction_ids: [],
    });
  }

  const trials = await sql<{ trial_id: string; service: string; ends_on: string; status: string }>(
    "select trial_id, service, ends_on::text as ends_on, status from trials where status = 'active'",
  );
  for (const trial of trials) {
    const charged = charges.some((row) => merchantKey(row.merchant).includes(merchantKey(trial.service)) && row.txn_date > trial.ends_on);
    if (charged) await sql("update trials set status = 'converted', updated_at = now() where trial_id = $1", [trial.trial_id]);
  }
  return listFindings();
}

export async function listFindings() {
  const items = await sql<{ finding_id: string; kind: string; status: string; merchant: string | null; amount: number | null; recovered: number; detail: string | null; transaction_ids: unknown; due_on: string | null }>(
    "select finding_id, kind, status, merchant, amount, recovered, detail, transaction_ids, due_on::text as due_on from money_findings order by status, kind, merchant",
  );
  return { items: items.map((row) => ({ ...row, amount: row.amount == null ? null : Number(row.amount), recovered: Number(row.recovered) })) };
}

export async function patchFinding(id: string, input: { status?: string; recovered?: number }) {
  const [row] = await sql<{ finding_id: string; merchant: string | null; recovered: number; savings_entry_id: string | null }>(
    "select finding_id, merchant, recovered, savings_entry_id from money_findings where finding_id = $1",
    [id],
  );
  if (!row) throw notFound("Finding");
  if (input.status && !STATUSES.includes(input.status as (typeof STATUSES)[number])) throw badRequest("Unknown status");
  const recovered = Number(input.recovered ?? row.recovered);
  let savingsId = row.savings_entry_id;
  if (input.status === "recovered" && recovered > 0 && !savingsId) {
    const saved = await createGrokSavings({
      date: await getToday(),
      action: `Recovered ${row.merchant ?? "charge"}`,
      one_time_value_usd: recovered,
      basis: "Money-back finding marked recovered",
      status: "confirmed",
      type: "refund",
    });
    savingsId = saved.entry_id;
  }
  await sql(
    `update money_findings set status = coalesce($2, status), recovered = $3, savings_entry_id = $4, updated_at = now() where finding_id = $1`,
    [id, input.status ?? null, recovered, savingsId],
  );
  return listFindings();
}

export async function markExpectedRefund(input: { merchant: string; amount: number; marked_on?: string; note?: string | null; transaction_id?: string | null }) {
  if (!input.merchant || !(input.amount > 0)) throw badRequest("merchant and amount are required");
  const id = newId("refund");
  await sql(
    "insert into expected_refunds (refund_id, merchant, amount, marked_on, note, transaction_id) values ($1, $2, $3, $4, $5, $6)",
    [id, input.merchant, input.amount, input.marked_on ?? (await getToday()), input.note ?? null, input.transaction_id ?? null],
  );
  return scanMoneyBack();
}

export async function listDuplicateRules() {
  return { items: await sql<{ merchant: string; never_duplicate: boolean }>("select merchant, never_duplicate from duplicate_merchant_rules order by merchant") };
}

export async function saveDuplicateRule(input: { merchant: string; never_duplicate: boolean }) {
  const merchant = merchantKey(input.merchant);
  if (!merchant) throw badRequest("merchant is required");
  if (input.never_duplicate) {
    await sql(
      `insert into duplicate_merchant_rules (merchant, never_duplicate, updated_at) values ($1, true, now())
       on conflict (merchant) do update set never_duplicate = true, updated_at = now()`,
      [merchant],
    );
    await sql(
      `update money_findings set status = 'dismissed', updated_at = now()
       where kind = 'duplicate' and status = 'open' and lower(regexp_replace(coalesce(merchant, ''), '[^a-zA-Z0-9]+', ' ', 'g')) = $1`,
      [merchant],
    );
  } else {
    await sql("delete from duplicate_merchant_rules where merchant = $1", [merchant]);
  }
  return scanMoneyBack();
}

export async function listReturnWindows() {
  return { items: await sql<{ merchant: string; days: number }>("select merchant, days from return_windows order by merchant"), default_days: 30 };
}

export async function saveReturnWindow(merchant: string, days: number) {
  if (!merchant || !(days > 0)) throw badRequest("merchant and days are required");
  await sql(
    `insert into return_windows (merchant, days) values ($1, $2) on conflict (merchant) do update set days = excluded.days`,
    [merchant.toLowerCase(), days],
  );
  return listReturnWindows();
}

export async function listTrials() {
  const today = await getToday();
  const items = await sql<{ trial_id: string; service: string; started_on: string | null; ends_on: string; price_after: number | null; card: string | null; status: string; note: string | null }>(
    "select trial_id, service, started_on::text as started_on, ends_on::text as ends_on, price_after, card, status, note from trials order by ends_on",
  );
  return {
    items: items.map((row) => ({ ...row, ending_soon: row.status === "active" && diffDays(today, row.ends_on) >= 0 && diffDays(today, row.ends_on) <= 3 })),
  };
}

export async function saveTrial(input: { trial_id?: string; service: string; started_on?: string | null; ends_on: string; price_after?: number | null; card?: string | null; status?: string; note?: string | null }) {
  if (!input.service || !input.ends_on) throw badRequest("service and ends_on are required");
  const id = input.trial_id ?? newId("trial");
  await sql(
    `insert into trials (trial_id, service, started_on, ends_on, price_after, card, status, note)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (trial_id) do update set service = excluded.service, started_on = excluded.started_on, ends_on = excluded.ends_on,
       price_after = excluded.price_after, card = excluded.card, status = excluded.status, note = excluded.note, updated_at = now()`,
    [id, input.service, input.started_on ?? null, input.ends_on, input.price_after ?? null, input.card ?? null, input.status ?? "active", input.note ?? null],
  );
  return listTrials();
}

function watchAction(row: { kind: string; basic_economy: boolean; price_paid: number; latest_price: number | null; return_by: string | null; refundable: boolean | null; changeable: boolean | null }, today: string) {
  const savings = row.latest_price == null ? null : round2(row.price_paid - row.latest_price);
  if (row.kind === "flight") {
    if (row.basic_economy) return { savings, action: "No fare-difference credit on basic economy" };
    if (savings != null && savings > 0 && (row.changeable || row.refundable)) return { savings, action: "Rebook or change for the fare difference as credit" };
    return { savings, action: "Watch the fare" };
  }
  if (savings != null && savings > 0 && row.return_by && row.return_by >= today) return { savings, action: "Price adjust, or return and rebuy" };
  return { savings, action: "Return window closed" };
}

export async function listPriceWatches() {
  const today = await getToday();
  const items = await sql<{
    watch_id: string; kind: string; item: string | null; merchant: string | null; airline: string | null; confirmation: string | null; route: string | null;
    price_paid: number; latest_price: number | null; return_by: string | null; refundable: boolean | null; changeable: boolean | null; basic_economy: boolean; url: string | null; history: unknown;
  }>("select watch_id, kind, item, merchant, airline, confirmation, route, price_paid, latest_price, return_by::text as return_by, refundable, changeable, basic_economy, url, history from price_watches order by created_at desc");
  return { items: items.map((row) => ({ ...row, ...watchAction(row, today) })) };
}

export async function savePriceWatch(input: Record<string, unknown>) {
  const kind = input.kind === "flight" ? "flight" : "purchase";
  const price = Number(input.price_paid);
  if (!(price > 0)) throw badRequest("price_paid is required");
  const id = typeof input.watch_id === "string" ? input.watch_id : newId("watch");
  await sql(
    `insert into price_watches (watch_id, kind, item, merchant, airline, confirmation, route, depart_on, return_on, fare_brand, price_paid, url, return_by, refundable, changeable, basic_economy)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     on conflict (watch_id) do update set item = excluded.item, merchant = excluded.merchant, price_paid = excluded.price_paid, url = excluded.url, return_by = excluded.return_by`,
    [id, kind, input.item ?? null, input.merchant ?? null, input.airline ?? null, input.confirmation ?? null, input.route ?? null, input.depart_on ?? null, input.return_on ?? null, input.fare_brand ?? null, price, input.url ?? null, input.return_by ?? null, input.refundable ?? null, input.changeable ?? null, Boolean(input.basic_economy)],
  );
  return listPriceWatches();
}

export async function checkPrice(id: string, price: number) {
  if (!(price >= 0)) throw badRequest("price is required");
  const [row] = await sql<{ history: { date: string; price: number }[] }>("select history from price_watches where watch_id = $1", [id]);
  if (!row) throw notFound("Price watch");
  const today = await getToday();
  const history = [...(Array.isArray(row.history) ? row.history : []), { date: today, price }];
  await sql("update price_watches set latest_price = $2, checked_on = $3, history = $4::jsonb where watch_id = $1", [id, price, today, JSON.stringify(history)]);
  return listPriceWatches();
}

export async function listSettlements() {
  return { items: await sql<{ settlement_id: string; name: string; url: string | null; deadline: string | null; eligibility: string | null; proof_needed: string | null; estimated_payout: number | null; status: string }>(
    "select settlement_id, name, url, deadline::text as deadline, eligibility, proof_needed, estimated_payout, status from settlements order by deadline nulls last, name",
  ) };
}

export async function saveSettlement(input: Record<string, unknown>) {
  if (!input.name) throw badRequest("name is required");
  const id = typeof input.settlement_id === "string" ? input.settlement_id : newId("settle");
  const status = typeof input.status === "string" ? input.status : "candidate";
  if (!["candidate", "filed", "paid", "dismissed"].includes(status)) throw badRequest("Unknown status");
  await sql(
    `insert into settlements (settlement_id, name, url, deadline, eligibility, proof_needed, estimated_payout, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (settlement_id) do update set name = excluded.name, url = excluded.url, deadline = excluded.deadline, eligibility = excluded.eligibility,
       proof_needed = excluded.proof_needed, estimated_payout = excluded.estimated_payout, status = excluded.status, updated_at = now()`,
    [id, input.name, input.url ?? null, input.deadline ?? null, input.eligibility ?? null, input.proof_needed ?? null, input.estimated_payout ?? null, status],
  );
  return listSettlements();
}

export async function getMoneyBack() {
  await scanMoneyBack();
  const [findings, trials, watches, settlements, windows] = await Promise.all([
    listFindings(), listTrials(), listPriceWatches(), listSettlements(), listReturnWindows(),
  ]);
  return { findings: findings.items, trials: trials.items, price_watches: watches.items, settlements: settlements.items, return_windows: windows.items };
}
