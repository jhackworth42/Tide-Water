import { z } from "zod";
import { authorize } from "../auth";
import { ApiError } from "../errors";
import { restoreRetiredAccounts } from "../holdings-repair";
import { ensureSeeded } from "../seed";
import { ensureHyperliquidDedupe } from "../trade-dedupe";
import { openapi } from "./openapi";
import { routes, type Route } from "./routes";

const NO_STORE = { "cache-control": "private, no-store" };
const MAX_BODY = 4_000_000;

const compiled = routes.map((route) => ({
  route,
  names: [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
  // A literal path has to beat a parameter, so "/rules/apply" never reads as a rule id.
  pattern: new RegExp(`^${route.path.replace(/\./g, "\\.").replace(/\{\w+\}/g, "([^/]+?)")}$`),
})).sort((a, b) => a.names.length - b.names.length);

function match(method: string, path: string): { route: Route; params: Record<string, string> } {
  const hits = compiled.flatMap((c) => {
    const m = path.match(c.pattern);
    return m ? [{ ...c, values: m.slice(1) }] : [];
  });
  if (hits.length === 0) throw new ApiError(404, "not_found", "There is no such endpoint. See /api/v1/openapi.json");
  const hit = hits.find((h) => h.route.method === method);
  if (!hit) throw new ApiError(405, "method_not_allowed", `Use ${[...new Set(hits.map((h) => h.route.method))].join(", ")}`);
  try {
    return { route: hit.route, params: Object.fromEntries(hit.names.map((n, i) => [n, decodeURIComponent(hit.values[i])])) };
  } catch {
    throw new ApiError(400, "bad_request", "The path is not valid");
  }
}

async function readForm(request: Request) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "invalid_request", "Send the CSV in the file field");
  if (file.size > 25_000_000) throw new ApiError(413, "too_large", "Send at most 25 MB");
  const prefix = form.get("wallet_prefix");
  return { csv: await file.text(), wallet_prefix: typeof prefix === "string" && prefix.trim() ? prefix : "Coinbase,Kraken" };
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ApiError(413, "too_large", "Send at most 4 MB per request");
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The body is not valid JSON");
  }
}

/** Turns any thrown error into a safe one. Database text never reaches the caller. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof z.ZodError) {
    const issues = error.issues.slice(0, 20).map((i) => ({ path: i.path.join("."), message: i.message }));
    const first = issues[0];
    return new ApiError(400, "invalid_request", first.path ? `${first.path}: ${first.message}` : first.message, issues);
  }
  const code = (error as { code?: string } | null)?.code;
  if (code === "23503") return new ApiError(400, "unknown_reference", "The request names a record that does not exist");
  if (code?.startsWith("22") || code === "23514") return new ApiError(400, "invalid_value", "A value is out of range or malformed");
  console.error("request failed", error instanceof Error ? error.message : "unknown error");
  return new ApiError(500, "internal_error", "Something went wrong on the server");
}

export async function handleApi(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "") || "/";
    if (request.method === "GET" && (path === "/openapi.json" || path === "/")) {
      return Response.json(openapi(), { headers: { "cache-control": "private, max-age=300" } });
    }
    const { route, params } = match(request.method, path);
    const caller = await authorize(request);
    const query = route.query ? route.query.parse(Object.fromEntries(url.searchParams)) : {};
    const body = route.form ? await readForm(request) : route.body ? route.body.parse(await readJson(request)) : {};
    await ensureSeeded();
    await restoreRetiredAccounts();
    await ensureHyperliquidDedupe();
    const result = await route.handler({ query, body, params, caller } as never);
    if (route.csv) {
      const name = path.split("/").pop()!.replace("export", "transactions");
      // Streamed, because the host caps the size of a buffered response.
      return new Response(new Blob([result as string]).stream(), {
        headers: { ...NO_STORE, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "")}"` },
      });
    }
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    const e = toApiError(error);
    return Response.json(
      { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } },
      { status: e.status, headers: NO_STORE },
    );
  }
}
