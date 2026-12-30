import {
  addressProblem, CHAIN_LABEL, EVM_CHAINS, normalizeAddress, shortAddress, WALLET_KIND_LABEL, type EvmChain, type WalletKind,
} from "@/lib/wallets";
import { deleteAccounts, listAccounts } from "./accounts";
import { readEvm } from "./chain/evm";
import { readHyperliquid } from "./chain/hyperliquid";
import { getPrices } from "./chain/prices";
import { readSolana } from "./chain/solana";
import type { Held, WalletRead } from "./chain/types";
import { sql, withTx, type Query } from "./db";
import { ApiError, badRequest, notFound } from "./errors";
import { getToday, round2, stableHash } from "./settings";
import { syncBatch } from "./sync";
import { dedupeHyperliquidTrades, hasHyperliquidConnector } from "./trade-dedupe";

const MAX_WALLETS = 50;
/** Longest one wallet may take, so the request ends before the host's 60 second limit. */
const WALLET_TIME = 20_000;
/** Wallets not started by then wait for the next "sync all". */
const START_BY = 35_000;
const AT_ONCE = 4;
const SOURCE = "wallet";

export type Wallet = {
  id: string;
  label: string | null;
  address: string;
  kind: WalletKind;
  chains: EvmChain[];
  enabled: boolean;
  last_synced_at: string | null;
  last_sync_status: "ok" | "partial" | "error" | null;
  last_sync_error: string | null;
  created_at: string;
  /** The account its balances go to, once it has synced. */
  account_id: string | null;
  value: number | null;
  /** Other accounts that seem to hold the same address, which would count it twice. */
  also_in: { account_id: string; name: string }[];
};
type Stored = Omit<Wallet, "account_id" | "value" | "also_in"> & { holdings: Record<string, Kept> };
/** One chain or venue as it last answered. */
type Kept = { as_of: string; holdings: Held[] };

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
const SELECT = `select id, label, address, kind, chains, enabled, last_sync_status, last_sync_error, holdings,
  to_char(last_synced_at at time zone 'utc', ${ISO}) as last_synced_at, to_char(created_at at time zone 'utc', ${ISO}) as created_at
  from wallets`;

async function find(id: string, q: Query = sql, lock = false): Promise<Stored> {
  const [row] = await q<Stored>(`${SELECT} where id = $1${lock ? " for update" : ""}`, [id]);
  if (!row) throw notFound("Wallet");
  return row;
}

const accountName = (w: Pick<Stored, "kind" | "label" | "address">) =>
  `${w.kind === "hyperliquid" ? "Hyperliquid" : "Wallet"} \u2014 ${w.label ?? shortAddress(w.address)}`;

async function describe(rows: Stored[]): Promise<Wallet[]> {
  if (rows.length === 0) return [];
  const accounts = await listAccounts({ include_inactive: true });
  const ids = new Set((await sql<{ id: string }>("select id from wallets")).map((w) => w.id));
  const others = accounts.filter((a) => !ids.has(a.account_id)).map((a) => ({
    account_id: a.account_id, name: a.name, text: [a.account_id, a.account_name, a.nickname].join(" ").toLowerCase(),
  }));
  return rows.map(({ holdings: _holdings, ...w }) => {
    const account = accounts.find((a) => a.account_id === w.id);
    const full = w.address.toLowerCase();
    const short = shortAddress(full);
    return {
      ...w,
      account_id: account ? w.id : null,
      value: account ? account.balance : null,
      also_in: others.filter((o) => [full, short, short.replace("\u2026", "...")].some((x) => o.text.includes(x)))
        .map(({ account_id, name }) => ({ account_id, name })),
    };
  });
}

export async function listWallets(): Promise<{ items: Wallet[]; total_value: number }> {
  const items = await describe(await sql<Stored>(`${SELECT} order by wallets.created_at, id`));
  return { items, total_value: round2(items.reduce((sum, w) => sum + (w.value ?? 0), 0)) };
}

export async function getWallet(id: string): Promise<Wallet> {
  return (await describe([await find(id)]))[0];
}

function pickChains(kind: WalletKind, chains: EvmChain[] | undefined): EvmChain[] {
  if (kind !== "evm") {
    if (chains?.length) throw badRequest("Only EVM wallets have chains");
    return [];
  }
  if (chains?.length === 0) throw badRequest("Pick at least one chain");
  return EVM_CHAINS.filter((c) => !chains || chains.includes(c));
}

export async function addWallet(input: { address: string; kind: WalletKind; label?: string | null; chains?: EvmChain[] }): Promise<Wallet> {
  const problem = addressProblem(input.kind, input.address);
  if (problem) throw badRequest(problem);
  const address = normalizeAddress(input.kind, input.address);
  const chains = pickChains(input.kind, input.chains);
  // The same wallet always gets the same id, so adding it again after removing it cannot duplicate its trades.
  const id = `wallet_${stableHash("wallet", input.kind, address).slice(0, 16)}`;
  await withTx(async (q) => {
    const [{ n }] = await q<{ n: number }>("select count(*) as n from wallets");
    if (n >= MAX_WALLETS) throw badRequest(`You can track up to ${MAX_WALLETS} wallets`);
    const added = await q(
      `insert into wallets (id, label, address, kind, chains) values ($1, $2, $3, $4, $5::text[]) on conflict do nothing returning id`,
      [id, input.label?.trim() || null, address, input.kind, chains],
    );
    if (added.length === 0) {
      throw new ApiError(409, "already_exists", `This ${WALLET_KIND_LABEL[input.kind]} wallet is already on your list`);
    }
  });
  return getWallet(id);
}

export async function updateWallet(id: string, input: { label?: string | null; chains?: EvmChain[]; enabled?: boolean }): Promise<Wallet> {
  await withTx(async (q) => {
    const w = await find(id, q, true);
    const next = {
      ...w,
      label: input.label === undefined ? w.label : input.label?.trim() || null,
      chains: input.chains ? pickChains(w.kind, input.chains) : w.chains,
      enabled: input.enabled ?? w.enabled,
    };
    await q("update wallets set label = $2, chains = $3::text[], enabled = $4 where id = $1", [id, next.label, next.chains, next.enabled]);
    if (next.label !== w.label) {
      await q("update accounts set account_name = $2 where account_id = $1", [id, accountName(next)]);
      await q("update trades set account_name = $2 where account_id = $1", [id, accountName(next)]);
    }
  });
  return getWallet(id);
}

/** Removes the wallet with its account, balances, positions and trades. */
export async function removeWallet(id: string) {
  await find(id);
  await withTx((q) => deleteAccounts(q, [id]));
  return { deleted: id };
}

const read = (w: Stored, signal: AbortSignal): Promise<WalletRead> =>
  w.kind === "evm" ? readEvm(w.address, w.chains, signal)
    : w.kind === "solana" ? readSolana(w.address, signal)
      : readHyperliquid(w.address, signal);

type Row = { asset: string; name: string; places: string[]; quantity: number; price: number | null; value: number | null; cost: number | null };

/** One row per asset, because positions are keyed on account and asset. */
function combine(kept: Record<string, Kept>): Row[] {
  const rows = new Map<string, Row>();
  for (const [key, { holdings }] of Object.entries(kept)) {
    for (const h of holdings) {
      const value = h.value ?? (h.price === null ? null : h.quantity * h.price);
      // Dust worth less than a cent only adds clutter.
      if (value !== null && Math.abs(value) < 0.01 && !h.perp) continue;
      const place = CHAIN_LABEL[key as EvmChain];
      const row = rows.get(h.asset);
      if (!row) {
        rows.set(h.asset, { asset: h.asset, name: h.name, places: place ? [place] : [], quantity: h.quantity, price: h.price, value, cost: h.cost ?? null });
        continue;
      }
      row.quantity += h.quantity;
      row.price ??= h.price;
      row.value = row.value === null && value === null ? null : (row.value ?? 0) + (value ?? 0);
      row.cost = null;
      if (place) row.places.push(place);
    }
  }
  return [...rows.values()];
}

const NATIVE: Record<WalletKind, string> = { evm: "ETH", solana: "SOL", hyperliquid: "USDC" };
const list = (items: string[]) => new Intl.ListFormat("en-US").format(items);

export type SyncResult = { wallet: Wallet; positions: number; trades_added: number };

/** A read that collapses a balance which had value yesterday is stale, not a real empty wallet. */
export function dropsKnownBalance(prior: number, next: number) {
  return prior > 50 && next < prior * 0.05;
}

export async function syncWallet(id: string): Promise<SyncResult> {
  const w = await find(id);
  const signal = AbortSignal.timeout(WALLET_TIME);
  const { sections, trades, warnings } = await read(w, signal);
  const at = new Date().toISOString();

  const kept: Record<string, Kept> = {};
  const fresh = new Set<string>();
  const problems: string[] = [];
  for (const s of sections) {
    if (s.holdings) {
      kept[s.key] = { as_of: at, holdings: s.holdings };
      fresh.add(s.key);
    } else {
      const last = w.holdings[s.key];
      if (last) kept[s.key] = last;
      problems.push(`${s.label}: ${s.error}.${last ? ` Using balances from ${last.as_of.slice(0, 10)}.` : " Not counted yet."}`);
    }
  }
  if (fresh.size === 0) {
    await sql("update wallets set last_sync_status = 'error', last_sync_error = $2 where id = $1", [id, problems.join(" ").slice(0, 1000)]);
    return { wallet: await getWallet(id), positions: 0, trades_added: 0 };
  }

  const entries = Object.entries(kept).flatMap(([key, k]) => k.holdings.map((h) => ({ h, fresh: fresh.has(key) })));
  const { prices, old } = await getPrices(entries.flatMap(({ h, fresh: f }) => (h.price_id && (h.price === null || !f) ? [h.price_id] : [])));
  const before = new Map(Object.values(w.holdings).flatMap((k) => k.holdings.flatMap((h) => (h.price === null ? [] : [[h.asset, h.price] as const]))));
  const stale = new Set<string>();
  const unpriced = new Set<string>();
  const price = (h: Held, isFresh: boolean): Held => {
    if (h.value !== undefined || !h.price_id || (isFresh && h.price !== null)) return h;
    const live = prices.get(h.price_id);
    if (live !== undefined) {
      if (old.includes(h.price_id)) stale.add(h.asset);
      return { ...h, price: live };
    }
    const last = h.price ?? before.get(h.asset) ?? null;
    (last === null ? unpriced : stale).add(h.asset);
    return { ...h, price: last };
  };
  for (const [key, k] of Object.entries(kept)) kept[key] = { ...k, holdings: k.holdings.map((h) => price(h, fresh.has(key))) };
  if (stale.size) problems.push(`Live prices were not available for ${list([...stale])}, so the last known ones are used.`);
  if (unpriced.size) problems.push(`No price was found for ${list([...unpriced])}, so it counts as $0.`);
  problems.push(...warnings.map((x) => `${x}.`));

  const rows = combine(kept);
  // A wallet that was emptied still needs a row for today, or the last positions would stay the newest.
  if (rows.length === 0) rows.push({ asset: NATIVE[w.kind], name: "Nothing held", places: [], quantity: 0, price: null, value: 0, cost: null });
  const today = await getToday();
  const nextValue = round2(rows.reduce((sum, r) => sum + round2(r.value ?? 0), 0));
  const [prior] = await sql<{ balance: number }>(
    "select balance from balance_history where account_id = $1 and balance_date < $2 order by balance_date desc limit 1",
    [id, today],
  );
  if (prior && dropsKnownBalance(prior.balance, nextValue)) {
    await sql(
      "update wallets set last_sync_status = 'partial', last_sync_error = $2 where id = $1",
      [id, "Stale: this read would drop a balance that had value yesterday. The last balance is kept."],
    );
    return { wallet: await getWallet(id), positions: 0, trades_added: 0 };
  }
  const person = { account_id: id, account_name: accountName(w), institution: w.kind === "hyperliquid" ? "Hyperliquid" : `${WALLET_KIND_LABEL[w.kind]} wallet` };
  const status = problems.length ? "partial" : "ok";

  const synced = await syncBatch(
    {
      source: SOURCE,
      notes: person.account_name,
      // After the first sync only the balance is sent, so a name or type changed in the app stays.
      accounts: [{ account_id: id, balance: round2(rows.reduce((sum, r) => sum + round2(r.value ?? 0), 0)) }],
      positions: rows.map((r) => ({
        ...person, snapshot_date: today, asset: r.asset, asset_name: r.places.length ? `${r.name} on ${list([...new Set(r.places)])}` : r.name,
        quantity: r.quantity, price: r.price, value_usd: r.value === null ? null : round2(r.value), cost_basis_usd: r.cost === null ? null : round2(r.cost),
      })),
      // The hyperliquid:<address> import is the canonical fill history for this address.
      trades: w.kind === "hyperliquid" && await hasHyperliquidConnector(w.address) ? [] : trades.map((x) => ({ ...person, ...x })),
    },
    {
      async before(q) {
        // Locks the wallet, and stops here if it was removed while its balances loaded.
        const current = await find(id, q, true);
        await q(
          `with added as (insert into accounts (account_id, institution, account_name, account_type, last4, source, active)
             values ($1, $2, $3, 'crypto wallet', $4, $5, true) on conflict do nothing returning account_id)
           insert into account_profiles (account_id, kind) select account_id, 'crypto' from added`,
          [id, person.institution, accountName(current), w.address.slice(-4), SOURCE],
        );
        // An asset sold since an earlier sync today is not in the new rows, so its row has to go.
        await q(
          "delete from positions_snapshots where account_id = $1 and snapshot_date = $2 and asset <> all($3::varchar[])",
          [id, today, rows.map((r) => r.asset)],
        );
      },
      async after(q) {
        await dedupeHyperliquidTrades(q);
        await q(
          `update wallets set last_synced_at = $2::timestamptz, last_sync_status = $3, last_sync_error = $4, holdings = $5::jsonb where id = $1`,
          [id, at, status, problems.join(" ").slice(0, 1000) || null, JSON.stringify(kept)],
        );
      },
    },
  );
  return { wallet: await getWallet(id), positions: rows.length, trades_added: synced.results.trades?.rows_inserted ?? 0 };
}

export type SyncAllResult = {
  items: Wallet[]; ok: number; partial: number; failed: number;
  /** Wallets there was no time for. They go first in the next call. */
  waiting: number;
  trades_added: number;
};

/** Syncs every enabled wallet. One that fails is recorded on that wallet and never stops the rest. */
export async function syncWallets(): Promise<SyncAllResult> {
  const queue = await sql<{ id: string }>("select id from wallets where enabled order by last_synced_at nulls first, created_at");
  const started = Date.now();
  const result = { ok: 0, partial: 0, failed: 0, trades_added: 0 };
  const work = async () => {
    while (queue.length > 0 && Date.now() - started < START_BY) {
      const { id } = queue.shift()!;
      try {
        const { wallet, trades_added } = await syncWallet(id);
        result[wallet.last_sync_status === "ok" ? "ok" : wallet.last_sync_status === "partial" ? "partial" : "failed"] += 1;
        result.trades_added += trades_added;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) continue;
        console.error("wallet sync failed", error instanceof Error ? error.message : "unknown error");
        await sql("update wallets set last_sync_status = 'error', last_sync_error = $2 where id = $1", [id, "The balances loaded but could not be saved. Try again."])
          .catch(() => undefined);
        result.failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { ...result, waiting: queue.length, items: (await listWallets()).items };
}
