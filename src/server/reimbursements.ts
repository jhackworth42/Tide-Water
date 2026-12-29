import { diffDays } from "@/lib/dates";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

export type ReimbursementStatus = "due" | "submitted" | "reimbursed" | "written_off";
export type Reimbursement = {
  reimbursement_id: string;
  recurring_id: string;
  series_name: string;
  reimburser: string | null;
  transaction_id: string;
  txn_date: string;
  merchant: string;
  amount: number;
  status: ReimbursementStatus;
  submitted_at: string | null;
  note: string | null;
  report_id: string | null;
  reimbursed_at: string | null;
  deposit_transaction_id: string | null;
  created_at: string;
};

const EMPLOYER = /anchor labs|anchorage/i;
const PAYROLL = /payroll|gusto|paycheck|salary/i;
const DEFAULT_SERIES = /\bat\s*&?\s*t\b|\batt\b|xfinity|comcast/i;

export function defaultReimburser(name: string, merchantMatch?: string | null) {
  return DEFAULT_SERIES.test(`${name} ${merchantMatch ?? ""}`) ? "Anchorage" : null;
}

/** Mark AT&T and Xfinity/Comcast series reimbursable unless Jack already chose. */
export async function applyReimbursementDefaults() {
  const rows = await sql<{ recurring_id: string; name: string; merchant_match: string | null }>(
    "select recurring_id, name, merchant_match from recurring_items where not reimbursable_locked and not ignored",
  );
  for (const row of rows) {
    if (!defaultReimburser(row.name, row.merchant_match)) continue;
    await sql(
      "update recurring_items set reimbursable = true, reimburser = coalesce(reimburser, 'Anchorage') where recurring_id = $1 and not reimbursable_locked",
      [row.recurring_id],
    );
  }
}

/** One due item for every counted charge on a reimbursable series. */
export async function syncReimbursements() {
  await applyReimbursementDefaults();
  const charges = await sql<{ recurring_id: string; transaction_id: string; amount: number }>(
    `select t.recurring_id, t.transaction_id, abs(t.amount) as amount
     from transactions t
     join recurring_items r on r.recurring_id = t.recurring_id
     where r.reimbursable and not r.ignored and t.amount < 0 and not t.excluded`,
  );
  for (const charge of charges) {
    await sql(
      `insert into reimbursements (reimbursement_id, recurring_id, transaction_id, amount, status)
       values ($1, $2, $3, $4, 'due')
       on conflict (transaction_id) do nothing`,
      [newId("rmb"), charge.recurring_id, charge.transaction_id, charge.amount],
    );
  }
  await matchReimbursements();
}

async function readReimbursements(status?: ReimbursementStatus) {
  const items = await sql<Reimbursement>(
    `select b.reimbursement_id, b.recurring_id, r.name as series_name, r.reimburser, b.transaction_id,
       t.txn_date, t.merchant, b.amount, b.status, b.submitted_at, b.note, b.report_id, b.reimbursed_at,
       b.deposit_transaction_id, b.created_at::text as created_at
     from reimbursements b
     join recurring_items r on r.recurring_id = b.recurring_id
     join transactions t on t.transaction_id = b.transaction_id
     where $1::text is null or b.status = $1
     order by t.txn_date desc, b.reimbursement_id`,
    [status ?? null],
  );
  const all = status ? await sql<{ status: ReimbursementStatus; amount: number }>("select status, amount from reimbursements") : items;
  const sum = (want: ReimbursementStatus) => round2(all.filter((i) => i.status === want).reduce((s, i) => s + Number(i.amount), 0));
  return {
    status: status ?? "all",
    items,
    totals: {
      due: sum("due"),
      submitted: sum("submitted"),
      reimbursed: sum("reimbursed"),
      written_off: sum("written_off"),
    },
  };
}

export async function patchReimbursement(id: string, input: {
  status?: ReimbursementStatus;
  note?: string | null;
  report_id?: string | null;
  deposit_transaction_id?: string | null;
}) {
  const [row] = await sql<Reimbursement>("select * from reimbursements where reimbursement_id = $1", [id]);
  if (!row) throw notFound("Reimbursement");
  const today = await getToday();
  const status = input.status ?? row.status;
  if (input.deposit_transaction_id) {
    const [deposit] = await sql<{ transaction_id: string; amount: number }>(
      "select transaction_id, amount from transactions where transaction_id = $1",
      [input.deposit_transaction_id],
    );
    if (!deposit) throw notFound("Deposit");
    if (deposit.amount <= 0) throw badRequest("Link an incoming deposit");
  }
  await sql(
    `update reimbursements set status = $2, note = coalesce($3, note), report_id = coalesce($4, report_id),
       submitted_at = case when $2 in ('submitted', 'reimbursed') then coalesce(submitted_at, $5::date) else submitted_at end,
       reimbursed_at = case when $2 = 'reimbursed' then coalesce(reimbursed_at, $5::date) else reimbursed_at end,
       deposit_transaction_id = coalesce($6, deposit_transaction_id)
     where reimbursement_id = $1`,
    [id, status, input.note ?? null, input.report_id ?? null, today, input.deposit_transaction_id ?? null],
  );
  const listed = await readReimbursements();
  return listed.items.find((i) => i.reimbursement_id === id);
}

type Deposit = { transaction_id: string; txn_date: string; merchant: string; merchant_raw: string | null; amount: number; category_id: string | null };
type OpenItem = { reimbursement_id: string; amount: number; txn_date: string };

function payroll(row: { merchant: string; merchant_raw: string | null; category_id: string | null }) {
  return PAYROLL.test(`${row.merchant} ${row.merchant_raw ?? ""}`) || row.category_id === "paycheck";
}

function employerDeposit(row: Deposit) {
  return row.amount > 0 && !payroll(row) && EMPLOYER.test(`${row.merchant} ${row.merchant_raw ?? ""}`);
}

function subsetSum(items: OpenItem[], target: number): OpenItem[] | null {
  const pool = items.slice(0, 12);
  let best: OpenItem[] | null = null;
  const walk = (start: number, picked: OpenItem[], sum: number) => {
    if (picked.length && Math.abs(sum - target) <= 1) {
      if (!best || picked.length < best.length) best = [...picked];
      return;
    }
    if (sum - target > 1) return;
    for (let i = start; i < pool.length; i++) walk(i + 1, [...picked, pool[i]], round2(sum + pool[i].amount));
  };
  walk(0, [], 0);
  return best;
}

/** Match submitted items to an employer deposit, or to any incoming amount within $1 and 60 days. */
export async function matchReimbursements(input: { deposit_transaction_id?: string; reimbursement_ids?: string[] } = {}) {
  const today = await getToday();
  if (input.deposit_transaction_id && input.reimbursement_ids?.length) {
    const [deposit] = await sql<Deposit>(
      "select transaction_id, txn_date, merchant, merchant_raw, amount, category_id from transactions where transaction_id = $1",
      [input.deposit_transaction_id],
    );
    if (!deposit || deposit.amount <= 0) throw badRequest("Link an incoming deposit");
    await sql(
      `update reimbursements set status = 'reimbursed', reimbursed_at = $2, deposit_transaction_id = $3,
         submitted_at = coalesce(submitted_at, $2)
       where reimbursement_id = any($1::text[]) and status in ('due', 'submitted')`,
      [input.reimbursement_ids, deposit.txn_date, deposit.transaction_id],
    );
    return readReimbursements();
  }

  const used = new Set((await sql<{ deposit_transaction_id: string }>(
    "select deposit_transaction_id from reimbursements where deposit_transaction_id is not null",
  )).map((r) => r.deposit_transaction_id));
  const deposits = (await sql<Deposit>(
    `select transaction_id, txn_date, merchant, merchant_raw, amount, category_id
     from transactions where amount > 0 and not excluded and status = 'posted' order by txn_date, transaction_id`,
  )).filter((d) => !used.has(d.transaction_id) && !payroll(d) && d.txn_date <= today);

  for (const deposit of deposits) {
    const open = await sql<OpenItem>(
      `select b.reimbursement_id, b.amount, t.txn_date
       from reimbursements b join transactions t on t.transaction_id = b.transaction_id
       where b.status = 'submitted' and b.deposit_transaction_id is null
       order by t.txn_date, b.reimbursement_id`,
    );
    const nearby = open.filter((item) => {
      const gap = diffDays(item.txn_date, deposit.txn_date);
      return gap >= 0 && gap <= 60;
    });
    const employer = employerDeposit(deposit);
    const hit = subsetSum(nearby, deposit.amount);
    if (!hit) continue;
    if (!employer && Math.abs(hit.reduce((s, i) => s + i.amount, 0) - deposit.amount) > 1) continue;
    await sql(
      `update reimbursements set status = 'reimbursed', reimbursed_at = $2, deposit_transaction_id = $3
       where reimbursement_id = any($1::text[])`,
      [hit.map((i) => i.reimbursement_id), deposit.txn_date, deposit.transaction_id],
    );
  }
  return readReimbursements();
}

export async function listReimbursements(status?: ReimbursementStatus) {
  await syncReimbursements();
  return readReimbursements(status);
}
