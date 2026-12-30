import { createPrivateKey, sign } from "node:crypto";
import { listAccounts } from "./accounts";
import { closeOn, historicalCloses } from "./prices";
import { getToday, round2, stableHash } from "./settings";
import { getSetting, setSetting } from "./settings";
import { syncBatch } from "./sync";

const SOURCE = "coinbase";
const FRESH_MS = 15 * 60_000;

export function coinbaseConfigured() {
  return Boolean(process.env.COINBASE_API_KEY?.trim() && process.env.COINBASE_API_SECRET?.trim());
}

type CoinbaseSync = { status: "idle" | "ok" | "error"; reason?: string; positions?: number };

function jwt(method: string, path: string, key: string, secret: string) {
  const pem = secret.includes("BEGIN") ? secret : secret.replace(/\\n/g, "\n");
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: key, nonce: crypto.randomUUID(), typ: "JWT" })).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    sub: key, iss: "cdp", nbf: now, exp: now + 120, uri: `${method} api.coinbase.com${path}`,
  })).toString("base64url");
  const body = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(body), { key: createPrivateKey(pem), dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}

async function brokerageAccounts() {
  const key = process.env.COINBASE_API_KEY?.trim() ?? "";
  const secret = process.env.COINBASE_API_SECRET?.trim() ?? "";
  const path = "/api/v3/brokerage/accounts";
  const res = await fetch(`https://api.coinbase.com${path}`, {
    headers: { authorization: `Bearer ${jwt("GET", path, key, secret)}`, accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Coinbase answered with error ${res.status}`);
  const json = await res.json() as { accounts?: { currency?: string; available_balance?: { value?: string }; hold?: { value?: string } }[] };
  return json.accounts ?? [];
}

/** Read Coinbase coin balances when a read-only key is set. Missing keys do nothing. */
export async function syncCoinbase(force = false): Promise<CoinbaseSync> {
  if (!coinbaseConfigured()) return { status: "idle", reason: "Coinbase key is not set" };
  const last = await getSetting<{ at: number }>("coinbase_sync");
  if (!force && last && Date.now() - last.at < FRESH_MS) return { status: "ok" };
  try {
    const today = await getToday();
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    const rows = await brokerageAccounts();
    const existing = (await listAccounts({ include_inactive: true })).find((a) => /coinbase/i.test(`${a.institution ?? ""} ${a.name}`));
    const accountId = existing?.account_id ?? "coinbase";
    const positions = [];
    for (const row of rows) {
      const asset = (row.currency ?? "").toUpperCase();
      const quantity = Number(row.available_balance?.value ?? 0) + Number(row.hold?.value ?? 0);
      if (!asset || !(quantity > 0)) continue;
      const cash = asset === "USD" || asset === "USDC";
      const price = cash ? 1 : closeOn((await historicalCloses(asset, from, today, { crypto: true })).closes, today)?.close ?? null;
      positions.push({
        snapshot_key: stableHash(SOURCE, accountId, today, asset),
        snapshot_date: today,
        account_id: accountId,
        institution: "Coinbase",
        account_name: existing?.name ?? "Coinbase",
        asset,
        asset_name: asset,
        quantity,
        price,
        value_usd: price == null ? null : round2(quantity * price),
        cost_basis_usd: null,
      });
    }
    if (positions.length) {
      await syncBatch({
        source: SOURCE,
        accounts: existing ? [] : [{ account_id: accountId, institution: "Coinbase", account_name: "Coinbase", account_type: "crypto exchange", balance: round2(positions.reduce((s, p) => s + (p.value_usd ?? 0), 0)) }],
        positions,
      });
    }
    await setSetting("coinbase_sync", { at: Date.now(), status: "ok" });
    return { status: "ok", positions: positions.length };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Coinbase sync failed";
    await setSetting("coinbase_sync", { at: Date.now(), status: "error", reason }).catch(() => undefined);
    return { status: "error", reason };
  }
}

export async function syncCoinbaseIfDue() {
  if (!coinbaseConfigured()) return;
  await syncCoinbase(false);
}
