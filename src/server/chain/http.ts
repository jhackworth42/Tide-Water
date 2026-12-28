/** A request to a public server that failed. The message is safe to show: it names the host, never the full URL, which can hold a key. */
export class ChainError extends Error {
  constructor(message: string, readonly retry = false) {
    super(message);
  }
}

export const reasonOf = (error: unknown) =>
  error instanceof ChainError ? error.message : "an unexpected answer";

const TIMEOUT = 6000;
export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type Ask = { body?: unknown; form?: Record<string, string>; signal?: AbortSignal };

export async function fetchJson<T>(url: string, { body, form, signal }: Ask = {}): Promise<T> {
  const host = new URL(url).hostname;
  const limits = [AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])];
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method: body !== undefined || form ? "POST" : "GET",
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: form ? new URLSearchParams(form) : body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any(limits),
      cache: "no-store",
    });
    text = await res.text();
  } catch {
    const late = limits.some((s) => s.aborted);
    throw new ChainError(late ? `${host} took too long to answer` : `${host} could not be reached`, true);
  }
  if (res.status === 429) throw new ChainError(`${host} is limiting requests right now`, true);
  if (!res.ok) throw new ChainError(`${host} answered with error ${res.status}`, res.status >= 500);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ChainError(`${host} sent an answer that could not be read`);
  }
}

/** Tries once more after a short wait when the failure looks temporary. */
export async function withRetry<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ChainError && error.retry) || signal?.aborted) throw error;
    await pause(800);
    return run();
  }
}

/** Tries each source in turn and keeps the first answer. */
export async function firstOf<T>(sources: (() => Promise<T>)[], signal?: AbortSignal): Promise<T> {
  let last: unknown = new ChainError("no server is configured");
  for (const source of sources) {
    try {
      return await source();
    } catch (error) {
      last = error;
      if (signal?.aborted) break;
    }
  }
  throw last;
}

type RpcReply<T> = { result?: T; error?: { code?: number; message?: string } };

export async function rpcCall<T>(url: string, method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
  const reply = await fetchJson<RpcReply<T>>(url, { body: { jsonrpc: "2.0", id: 1, method, params }, signal });
  if (reply?.error || reply?.result === undefined || reply.result === null) {
    const limited = /rate|limit|too many/i.test(reply?.error?.message ?? "");
    throw new ChainError(`${new URL(url).hostname} ${limited ? "is limiting requests right now" : "refused the request"}`, limited);
  }
  return reply.result;
}
