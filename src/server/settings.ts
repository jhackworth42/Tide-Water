import { createHash, randomUUID } from "node:crypto";
import { todayIn } from "@/lib/dates";
import { sql, type Query } from "./db";

export async function getSetting<T>(key: string, q: Query = sql): Promise<T | null> {
  const [row] = await q<{ value: T }>("select value from app_settings where key = $1", [key]);
  return row ? row.value : null;
}

export async function setSetting(key: string, value: unknown, q: Query = sql): Promise<void> {
  await q(
    "insert into app_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value",
    [key, JSON.stringify(value)],
  );
}

/** Today in the owner's timezone, which the browser saves on its first visit. */
export async function getToday(q: Query = sql): Promise<string> {
  return todayIn((await getSetting<string>("timezone", q)) ?? "America/New_York");
}

export const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Same as `stable_hash` in db.py: sha256 of the parts joined by "|", first 24 hex characters. */
export function stableHash(...parts: unknown[]): string {
  const s = parts.map((p) => (p === null || p === undefined ? "" : String(p))).join("|");
  return createHash("sha256").update(s).digest("hex").slice(0, 24);
}
