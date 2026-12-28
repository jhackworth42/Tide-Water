import { diffDays, monthStart } from "@/lib/dates";
import { listAccounts } from "./accounts";
import { sql } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, newId, round2 } from "./settings";

export type GoalStatus = "active" | "ready" | "archived";
export type Goal = {
  goal_id: string;
  name: string;
  target_amount: number;
  saved_amount: number;
  target_date: string | null;
  account_id: string | null;
  account_name: string | null;
  status: GoalStatus;
  notes: string | null;
  progress: number;
  remaining: number;
  monthly_needed: number | null;
};

type Row = Omit<Goal, "progress" | "remaining" | "monthly_needed" | "account_name" | "saved_amount"> & {
  saved_amount: number;
  account_name: string | null;
  balance: number | null;
};

function shape(row: Row, today: string): Goal {
  const saved = round2(row.account_id && row.balance != null ? row.balance : row.saved_amount);
  const remaining = round2(Math.max(0, row.target_amount - saved));
  const months = row.target_date && row.target_date > today
    ? Math.max(1, Math.ceil(diffDays(today, row.target_date) / 30))
    : null;
  const status = row.status === "active" && saved >= row.target_amount ? "ready" : row.status;
  return {
    goal_id: row.goal_id,
    name: row.name,
    target_amount: row.target_amount,
    saved_amount: saved,
    target_date: row.target_date,
    account_id: row.account_id,
    account_name: row.account_name,
    status,
    notes: row.notes,
    progress: row.target_amount > 0 ? saved / row.target_amount : 0,
    remaining,
    monthly_needed: months && remaining > 0 ? round2(remaining / months) : null,
  };
}

const SELECT = `select g.goal_id, g.name, g.target_amount, g.saved_amount, g.target_date, g.account_id, g.status, g.notes,
  coalesce(p.nickname, a.account_name) as account_name, b.balance
  from goals g
  left join accounts a on a.account_id = g.account_id
  left join account_profiles p on p.account_id = g.account_id
  left join lateral (select balance from balance_history h where h.account_id = g.account_id order by balance_date desc limit 1) b on true`;

export async function listGoals() {
  const today = await getToday();
  const items = (await sql<Row>(`${SELECT} order by g.status, g.created_at`)).map((r) => shape(r, today));
  const active = items.filter((g) => g.status === "active" || g.status === "ready");
  const saved = round2(active.reduce((s, g) => s + Math.min(g.saved_amount, g.target_amount), 0));
  const target = round2(active.reduce((s, g) => s + g.target_amount, 0));
  const month = monthStart(today);
  return {
    items,
    saved,
    target,
    remaining: round2(Math.max(0, target - saved)),
    month,
  };
}

export type GoalInput = {
  name?: string;
  target_amount?: number;
  saved_amount?: number;
  target_date?: string | null;
  account_id?: string | null;
  status?: GoalStatus;
  notes?: string | null;
};

async function checkAccount(accountId: string | null | undefined) {
  if (!accountId) return;
  const accounts = await listAccounts({ include_inactive: true });
  if (!accounts.some((a) => a.account_id === accountId)) throw badRequest("That account does not exist");
}

export async function saveGoal(id: string | null, input: GoalInput) {
  await checkAccount(input.account_id);
  if (id === null) {
    if (!input.name?.trim() || !(input.target_amount && input.target_amount > 0)) throw badRequest("A goal needs a name and a target");
    id = newId("goal");
    await sql(
      `insert into goals (goal_id, name, target_amount, saved_amount, target_date, account_id, status, notes)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, input.name.trim(), input.target_amount, input.saved_amount ?? 0, input.target_date ?? null, input.account_id ?? null, input.status ?? "active", input.notes ?? null],
    );
  } else {
    const [row] = await sql("select goal_id from goals where goal_id = $1", [id]);
    if (!row) throw notFound("Goal");
    const sets: string[] = [];
    const params: unknown[] = [id];
    const put = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (input.name !== undefined) put("name", input.name.trim());
    if (input.target_amount !== undefined) put("target_amount", input.target_amount);
    if (input.saved_amount !== undefined) put("saved_amount", input.saved_amount);
    if (input.target_date !== undefined) put("target_date", input.target_date);
    if (input.account_id !== undefined) put("account_id", input.account_id);
    if (input.status !== undefined) put("status", input.status);
    if (input.notes !== undefined) put("notes", input.notes);
    if (sets.length) await sql(`update goals set ${sets.join(", ")} where goal_id = $1`, params);
  }
  const today = await getToday();
  const [saved] = await sql<Row>(`${SELECT} where g.goal_id = $1`, [id]);
  return shape(saved, today);
}

export async function deleteGoal(id: string) {
  const rows = await sql("delete from goals where goal_id = $1 returning goal_id", [id]);
  if (rows.length === 0) throw notFound("Goal");
  return { deleted: id };
}
