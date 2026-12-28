import { handleApi } from "@/server/api/handle";
import { handleMcp } from "@/server/mcp";

export const TOKEN = "test-token";
process.env.FINANCE_API_TOKEN = TOKEN;

const BASE = "http://localhost/api";
const bearer = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

export async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = bearer) {
  const res = await handleApi(
    new Request(`${BASE}/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  const text = await res.text();
  const json = res.headers.get("content-type")?.includes("json");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (json ? JSON.parse(text) : text) as any, headers: res.headers };
}

export async function rpc(message: unknown, headers: Record<string, string> = bearer) {
  const res = await handleMcp(new Request(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(message) }));
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}
