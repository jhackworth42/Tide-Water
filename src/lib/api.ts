"use client";

import useSWR, { mutate, type SWRConfiguration } from "swr";
import { toast } from "sonner";

export class RequestError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new RequestError("Can't reach the server. Check your connection and try again.", "offline", 0);
  }
  if (!res.headers.get("content-type")?.includes("application/json")) {
    // The host answers with its sign-in page once a session runs out.
    throw new RequestError("Your session has ended. Reload the page to sign in again.", "signed_out", res.status);
  }
  const data = await res.json();
  if (!res.ok) throw new RequestError(data.error?.message ?? "Something went wrong", data.error?.code ?? "error", res.status);
  return data as T;
}

const get = <T,>(path: string) => request<T>("GET", path);

export function useApi<T>(path: string | null, options?: SWRConfiguration<T, RequestError>) {
  return useSWR<T, RequestError>(path, get, { keepPreviousData: true, shouldRetryOnError: false, ...options });
}

/** Reloads whatever is on screen after a write, except something that was just deleted. */
export const refresh = (gone?: string) => mutate((key) => typeof key === "string" && key !== gone && !(gone && key.startsWith(`${gone}/`)));

/** Sends a write, reports a failure in a toast, and refreshes the screen. Returns null when it fails. */
export async function send<T = unknown>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, done?: string): Promise<T | null> {
  try {
    const result = await request<T>(method, path, body ?? (method === "DELETE" ? undefined : {}));
    if (done) toast.success(done);
    await refresh(method === "DELETE" ? path : undefined);
    return result;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

/** Builds a query string, leaving out empty values. */
export function qs(values: Record<string, string | number | boolean | string[] | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    p.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied");
  } catch {
    toast.error("Couldn't copy. Select the text and copy it by hand.");
  }
}
