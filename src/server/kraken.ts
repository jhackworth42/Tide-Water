import { createHash, createHmac } from "node:crypto";
import { getToday, round2, stableHash } from "./settings";
import { getSetting, setSetting } from "./settings";
import { syncBatch } from "./sync";
import { historicalCloses, closeOn } from "./prices";

const SOURCE = "kraken";
const ACCOUNT = "kraken";
const FRESH_MS = 15 * 60_000;
const PAGE_CAP = 40;

const ALIAS: Record<string, string> = {
  XXBT: "BTC", XBT: "BTC", XETH: "ETH", XXRP: "XRP", XLTC: "LTC", XXLM: "XLM", XXMR: "XMR",
  XZEC: "ZEC", XETC: "ETC", XREP: "REP", XMLN: "MLN", XDG: "DOGE", XXDG: "DOGE",
  ZUSD: "USD", ZEUR: "EUR", ZGBP: "GBP", ZCAD: "CAD", ZJPY: "JPY", ZAUSD: "AUD",
};

export type KrakenSync = {
  status: "idle" | "ok" | "error";
  reason?: string;
  positions?: number;
  trades?: number;
};

type KrakenAnswer<T> = { error?: string[]; result?: T };

let nonceAt = 0;
const nextNonce = () => {
  nonceAt = Math.max(Date.now(), nonceAt + 1);
  return String(nonceAt);
};

export function krakenConfigured() {
  return Boolean(process.env.KRAKEN_API_KEY?.trim() && process.env.KRAKEN_API_SECRET?.trim());
}

export function krakenAsset(raw: string) {
  const upper = raw.toUpperCase().replace(/\.(S|M|F|B|T|P)$/i, "");
  return ALIAS[upper] ?? upper.replace(/^X(?=[A-Z]{3}$)/, "").replace(/^Z(?=[A-Z]{3}$)/, "");
}

function sign(path: string, nonce: string, body: string, secret: string) {
  const hash = createHash("sha256").update(nonce + body).digest();
  return createHmac("sha512", Buffer.from(secret, "base64")).update(path).update(hash).digest("base64");
}

async function privateCall<T>(method: string, fields: Record<string, string> = {}): Promise<T> {
  const key = process.env.KRAKEN_API_KEY?.trim() ?? "";
  const secret = process.env.KRAKEN_API_SECRET?.trim() ?? "";
  const path = `/0/private/${method}`;
  const nonce = nextNonce();
  const body = new URLSearchParams({ nonce, ...fields }).toString();
  const res = await fetch(`https://api.kraken.com${path}`, {
    method: "POST",
    headers: {
      "API-Key": key,
      "API-Sign": sign(path, nonce, body, secret),
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body,
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Kraken answered with error ${res.status}`);
  const json = await res.json() as KrakenAnswer<T>;
  if (json.error?.length) throw new Error(json.error.join("; "));
  if (json.result == null) throw new Error("Kraken sent an empty answer");
  return json.result;
}

async function pages<T>(method: string, bag: string, extra: Record<string, string> = {}) {
  const rows: [string, T][] = [];
  let cursor = "";
  for (let page = 0; page < PAGE_CAP; page++) {
    const result = await privateCall<Record<string, unknown>>(method, {
      ...extra,
      with_cursor: "true",
      ...(cursor ? { cursor } : {}),
    });
    const chunk = (result[bag] ?? {}) as Record<string, T>;
    rows.push(...Object.entries(chunk));
    const next = (result.cursor as { next?: string } | undefined)?.next;
    if (!next || Object.keys(chunk).length === 0) break;
    cursor = next;
  }
  return rows;
}

function utcStamp(seconds: number) {
  const ms = seconds > 1e12 ? seconds : seconds * 1000;
  return new Date(ms).toISOString().replace("T", " ").replace("Z", "");
}

async function usdPrice(asset: string, day: string) {
  if (asset === "USD" || asset === "USDC" || asset === "USDT") return 1;
  const { closes } = await historicalCloses(asset, day, day, { crypto: true });
  return closeOn(closes, day)?.close ?? null;
}

function pairAsset(pair: string) {
  const clean = pair.toUpperCase().replace("/", "");
  for (const quote of ["USDT", "USDC", "USD", "EUR", "ZUSD", "ZEUR"]) {
    if (clean.endsWith(quote) && clean.length > quote.length) return krakenAsset(clean.slice(0, -quote.length));
  }
  return krakenAsset(clean);
}

let running: Promise<KrakenSync> | null = null;

/** Pull balances, ledger entries and trades. Stays idle when the read-only key is unset. */
export async function syncKraken(force = false): Promise<KrakenSync> {
  if (!krakenConfigured()) return { status: "idle", reason: "Kraken keys are not set" };
  if (running) return running;
  running = run(force).finally(() => { running = null; });
  return running;
}

async function run(force: boolean): Promise<KrakenSync> {
  const last = await getSetting<{ at: number }>("kraken_sync");
  if (!force && last?.at && Date.now() - last.at < FRESH_MS) return { status: "ok", reason: "Kraken was synced recently" };
  try {
    const today = await getToday();
    const balances = await privateCall<Record<string, string>>("Balance", { assetVersion: "1" });
    const positions = [];
    for (const [raw, qty] of Object.entries(balances)) {
      const quantity = Number(qty);
      if (!Number.isFinite(quantity) || quantity === 0) continue;
      const asset = krakenAsset(raw);
      const price = await usdPrice(asset, today);
      positions.push({
        snapshot_key: stableHash(SOURCE, ACCOUNT, today, asset),
        snapshot_date: today,
        account_id: ACCOUNT,
        institution: "Kraken",
        account_name: "Kraken",
        account_type: "crypto exchange",
        asset,
        asset_name: asset,
        quantity,
        price,
        value_usd: price == null ? null : round2(quantity * price),
        cost_basis_usd: null,
      });
    }

    const trades = [];
    const seenTrade = new Set<string>();
    for (const [id, trade] of await pages<Record<string, string>>("TradesHistory", "trades")) {
      const asset = pairAsset(trade.pair ?? "");
      const quantity = Number(trade.vol);
      const price = Number(trade.price);
      const cost = Number(trade.cost);
      const stamp = utcStamp(Number(trade.time));
      seenTrade.add(id);
      if (trade.postxid) seenTrade.add(trade.postxid);
      trades.push({
        trade_key: stableHash(SOURCE, "trade", id),
        account_id: ACCOUNT,
        institution: "Kraken",
        account_name: "Kraken",
        trade_date: stamp.slice(0, 10),
        trade_ts_utc: stamp,
        asset,
        asset_name: asset,
        asset_class: "cryptocurrency",
        side: (trade.type ?? "").toLowerCase() === "sell" ? "sell" : "buy",
        quantity,
        price,
        notional_usd: Number.isFinite(cost) ? cost : null,
        fee: Number(trade.fee) || 0,
        fee_asset: "USD",
        order_id: trade.ordertxid ?? id,
        raw_type: trade.type ?? "trade",
        is_cash_sweep: false,
      });
    }

    for (const [id, entry] of await pages<Record<string, string>>("Ledgers", "ledger")) {
      const kind = (entry.type ?? "").toLowerCase();
      if (kind === "trade" && (seenTrade.has(id) || seenTrade.has(entry.refid ?? ""))) continue;
      const asset = krakenAsset(entry.asset ?? "");
      if (asset === "USD") continue;
      const amount = Number(entry.amount);
      if (!Number.isFinite(amount) || amount === 0) continue;
      const stamp = utcStamp(Number(entry.time));
      const side = kind === "trade" ? (amount < 0 ? "sell" : "buy") : kind || "transfer";
      trades.push({
        trade_key: stableHash(SOURCE, "ledger", id),
        account_id: ACCOUNT,
        institution: "Kraken",
        account_name: "Kraken",
        trade_date: stamp.slice(0, 10),
        trade_ts_utc: stamp,
        asset,
        asset_name: asset,
        asset_class: "cryptocurrency",
        side,
        quantity: Math.abs(amount),
        price: null,
        notional_usd: null,
        fee: Number(entry.fee) || 0,
        fee_asset: asset,
        order_id: entry.refid ?? id,
        raw_type: entry.type ?? "ledger",
        is_cash_sweep: false,
      });
    }

    await syncBatch({
      source: SOURCE,
      notes: "Kraken read-only balances, ledger and trades",
      accounts: [{
        account_id: ACCOUNT, institution: "Kraken", account_name: "Kraken", account_type: "crypto exchange",
        balance: round2(positions.reduce((sum, row) => sum + (row.value_usd ?? 0), 0)),
      }],
      positions,
      trades,
    });
    await setSetting("kraken_sync", { at: Date.now(), status: "ok" });
    return { status: "ok", positions: positions.length, trades: trades.length };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Kraken sync failed";
    await setSetting("kraken_sync", { at: Date.now(), status: "error", reason }).catch(() => undefined);
    return { status: "error", reason };
  }
}

/** Refresh Kraken before holdings or trades are read. Missing keys do nothing. */
export async function syncKrakenIfDue() {
  if (!krakenConfigured()) return;
  await syncKraken(false);
}
