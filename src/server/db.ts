import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
// The platform sets CURSOR_APP_ID wherever the app is published, and nowhere else.
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
// On globalThis: dev servers load this module more than once, and each copy must
// share one database.
const cache = globalThis as unknown as { dbPool?: pg.Pool; dbLocal?: Promise<PGlite> };

// Dates and timestamps stay the strings Postgres sent, so no timezone shift can move
// a transaction to another day. Money and counts become numbers.
const asText = (v: string) => v;
const PARSERS: Record<number, (v: string) => unknown> = {
  1082: asText,
  1114: asText,
  1184: asText,
  1700: Number,
  20: Number,
};

function pool(): pg.Pool {
  if (!cache.dbPool) {
    const types = {
      getTypeParser: (oid: number, format?: string) =>
        PARSERS[oid] ?? pg.types.getTypeParser(oid, format as "text"),
    };
    cache.dbPool = new pg.Pool({
      connectionString: databaseUrl,
      max: 5,
      types: types as pg.CustomTypesConfig,
    });
    cache.dbPool.on("error", (e) => console.error("idle database client error", e.message));
  }
  return cache.dbPool;
}

function local(): Promise<PGlite> {
  // A build on the host can briefly run without DATABASE_URL, and the platform builds
  // it again, so only the published server refuses.
  const building =
    process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return cache.dbLocal;
}

async function startLocal(): Promise<PGlite> {
  // Two processes writing one PGlite folder corrupt it, and production builds run
  // several workers, so only the dev server keeps its data on disk.
  const persistent = process.env.NODE_ENV === "development";
  const db = new PGlite(persistent ? ".pglite" : "memory://", { parsers: PARSERS });
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir("migrations").catch(() => [])).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    // Close it so the next query's retry is the only PGlite open on the folder.
    await db.close().catch(() => undefined);
    throw error;
  }
}

export const sql: Query = async <T>(text: string, params: unknown[] = []) => {
  if (databaseUrl !== "") return (await pool().query(text, params)).rows as T[];
  return (await (await local()).query<T>(text, params)).rows;
};

/** Runs `fn` in one transaction; any throw rolls the whole thing back. */
export async function withTx<R>(fn: (q: Query) => Promise<R>): Promise<R> {
  if (databaseUrl === "") {
    const db = await local();
    return db.transaction(async (tx) =>
      fn(async <T>(text: string, params: unknown[] = []) => (await tx.query<T>(text, params)).rows),
    ) as Promise<R>;
  }
  const client = await pool().connect();
  try {
    await client.query("begin");
    const result = await fn(
      async <T>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows as T[],
    );
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Inserts plain objects in one statement. `table` and `cols` must be literals from code. */
export async function insertRows(
  q: Query,
  table: string,
  cols: readonly string[],
  rows: Record<string, unknown>[],
  onConflict = "",
): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += 2000) {
    const chunk = rows.slice(i, i + 2000);
    const list = cols.join(", ");
    const out = await q<{ n: number }>(
      `with ins as (insert into ${table} (${list})
         select ${list} from jsonb_populate_recordset(null::${table}, $1::jsonb) ${onConflict}
         returning 1) select count(*) as n from ins`,
      [JSON.stringify(chunk)],
    );
    n += out[0]?.n ?? 0;
  }
  return n;
}
