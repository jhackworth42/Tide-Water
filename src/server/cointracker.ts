import { addDays } from "@/lib/dates";
import { listAccounts, setBalance } from "./accounts";
import { sql } from "./db";
import { badRequest } from "./errors";
import { closeOn, historicalCloses, mapPool } from "./prices";
import { getToday, round2 } from "./settings";

const COINBASE_ID = "03da0721-6ac6-471f-b6ba-68674ae18ad2";
const CASH = /^(USD|USDC|USDT)$/i;

export type CoinLot = { wallet: string; asset: string; quantity: number; cost: number | null; acquired: string; id: string };

type Row = Record<string, string>;

function split(line: string) {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { current += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) { cells.push(current); current = ""; }
    else current += char;
  }
  cells.push(current);
  return cells;
}

function num(value: string | undefined) {
  if (value == null) return null;
  const text = value.trim();
  if (!text || text === "...") return null;
  const n = Number(text.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function day(value: string) {
  const match = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!match) return null;
  return `${match[3]}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

export function parseCointracker(csv: string) {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw badRequest("That CoinTracker file has no rows.");
  const headers = split(lines[0]).map((header) => header.trim());
  if (!headers.includes("Transaction ID") || !headers.includes("Type")) throw badRequest("That file is not a CoinTracker export.");
  return lines.slice(1).map((line) => {
    const cells = split(line);
    return Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? ""])) as Row;
  });
}

function prefixes(filter: string) {
  return filter.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
}

function inScope(wallet: string, allowed: string[]) {
  const name = wallet.trim().toLowerCase();
  return Boolean(name) && allowed.some((prefix) => name.startsWith(prefix));
}

function takeHifo(book: CoinLot[], quantity: number) {
  const taken: CoinLot[] = [];
  let left = quantity;
  while (left > 1e-10 && book.length) {
    let best = 0;
    for (let i = 1; i < book.length; i++) {
      const unit = (lot: CoinLot) => (lot.quantity > 0 && lot.cost != null ? lot.cost / lot.quantity : -1);
      if (unit(book[i]) > unit(book[best])) best = i;
    }
    const lot = book[best];
    const take = Math.min(left, lot.quantity);
    const portion = take / lot.quantity;
    taken.push({ ...lot, quantity: take, cost: lot.cost == null ? null : lot.cost * portion });
    lot.quantity -= take;
    if (lot.cost != null) lot.cost -= lot.cost * portion;
    left -= take;
    if (lot.quantity <= 1e-10) book.splice(best, 1);
  }
  return { taken, left };
}

/** Open lots per CoinTracker wallet. Transfers carry the source lots across. */
export function openCointrackerLots(rows: Row[], walletPrefix = "Coinbase,Kraken") {
  const allowed = prefixes(walletPrefix);
  const books = new Map<string, CoinLot[]>();
  const book = (wallet: string, asset: string) => {
    const key = `${wallet}|${asset.toUpperCase()}`;
    const lots = books.get(key) ?? [];
    books.set(key, lots);
    return lots;
  };
  const ordered = [...rows].sort((a, b) => (day(a.Date) ?? "").localeCompare(day(b.Date) ?? "") || a["Transaction ID"].localeCompare(b["Transaction ID"]));
  const seen = new Set<string>();
  for (const row of ordered) {
    const id = row["Transaction ID"]?.trim();
    const date = day(row.Date ?? "");
    if (!id || !date || seen.has(id)) continue;
    seen.add(id);
    const type = (row.Type ?? "").trim().toUpperCase();
    const receivedQty = num(row["Received Quantity"]) ?? 0;
    const sentQty = num(row["Sent Quantity"]) ?? 0;
    const received = (row["Received Currency"] ?? "").trim().toUpperCase();
    const sent = (row["Sent Currency"] ?? "").trim().toUpperCase();
    const receivedWallet = (row["Received Wallet"] ?? "").trim();
    const sentWallet = (row["Sent Wallet"] ?? "").trim();
    const receivedBasis = num(row["Received Cost Basis (USD)"]);
    const sentBasis = num(row["Sent Cost Basis (USD)"]);
    const feeQty = num(row["Fee Amount"]) ?? 0;
    const feeAsset = (row["Fee Currency"] ?? "").trim().toUpperCase();

    const spend = (wallet: string, asset: string, quantity: number) => {
      if (!inScope(wallet, allowed) || !asset || CASH.test(asset) || !(quantity > 0)) return [] as CoinLot[];
      return takeHifo(book(wallet, asset), quantity).taken;
    };
    const add = (wallet: string, asset: string, quantity: number, cost: number | null) => {
      if (!inScope(wallet, allowed) || !asset || CASH.test(asset) || !(quantity > 0)) return;
      book(wallet, asset).push({ wallet, asset, quantity, cost, acquired: date, id });
    };

    if (type === "TRANSFER" || (type === "SEND" && inScope(receivedWallet, allowed)) || (type === "RECEIVE" && inScope(sentWallet, allowed))) {
      const moved = spend(sentWallet, sent || received, sentQty || receivedQty);
      const asset = received || sent;
      const wallet = inScope(receivedWallet, allowed) ? receivedWallet : "";
      if (wallet) {
        if (moved.length) for (const lot of moved) add(wallet, asset, lot.quantity, lot.cost);
        else add(wallet, asset, receivedQty || sentQty, receivedBasis);
      }
    } else if (type === "BUY" || type === "RECEIVE" || type === "TRADE") {
      let cost = receivedBasis;
      if (cost == null && CASH.test(sent)) cost = sentBasis ?? sentQty;
      if (type === "TRADE" && sent && !CASH.test(sent)) {
        const moved = spend(sentWallet || receivedWallet, sent, sentQty);
        const carried = moved.reduce((sum, lot) => sum + (lot.cost ?? 0), 0);
        if (cost == null && moved.length && moved.every((lot) => lot.cost != null)) cost = carried;
      }
      add(receivedWallet || sentWallet, received, receivedQty, cost);
      if (type === "TRADE" && CASH.test(sent)) spend(sentWallet, sent, 0);
    } else if (type === "SELL" || type === "SEND") {
      spend(sentWallet, sent, sentQty);
    }

    if (feeQty > 0 && feeAsset && !CASH.test(feeAsset)) spend(sentWallet || receivedWallet, feeAsset, feeQty);
  }

  return [...books.values()].flat().filter((lot) => lot.quantity > 1e-8);
}

function venue(wallet: string) {
  const name = wallet.toLowerCase();
  if (name.startsWith("coinbase")) return "coinbase";
  if (name.startsWith("kraken")) return "kraken";
  return null;
}

async function krakenAccountId() {
  const accounts = await listAccounts({ include_inactive: true });
  const existing = accounts.find((account) => /kraken/i.test(`${account.institution ?? ""} ${account.name}`));
  if (existing) return existing.account_id;
  await sql(
    `insert into accounts (account_id, institution, account_name, account_type, source, active)
     values ('kraken', 'Kraken', 'Kraken', 'crypto exchange', 'manual', true)
     on conflict (account_id) do update set active = true`,
  );
  await sql("insert into account_profiles (account_id, kind, include_in_net_worth) values ('kraken', 'crypto', true) on conflict (account_id) do update set include_in_net_worth = true, kind = 'crypto'");
  return "kraken";
}

export async function importCointracker(input: { csv: string; wallet_prefix?: string }) {
  const rows = parseCointracker(input.csv);
  const lots = openCointrackerLots(rows, input.wallet_prefix ?? "Coinbase,Kraken");
  const today = await getToday();
  const krakenId = lots.some((lot) => venue(lot.wallet) === "kraken") ? await krakenAccountId() : null;
  const accounts = { coinbase: COINBASE_ID, kraken: krakenId };
  const held = new Map<string, { account_id: string; asset: string; quantity: number; cost: number | null }>();
  for (const lot of lots) {
    const which = venue(lot.wallet);
    const accountId = which === "coinbase" ? accounts.coinbase : which === "kraken" ? accounts.kraken : null;
    if (!accountId) continue;
    const key = `${accountId}|${lot.asset}`;
    const row = held.get(key) ?? { account_id: accountId, asset: lot.asset, quantity: 0, cost: 0 };
    row.quantity += lot.quantity;
    row.cost = row.cost == null || lot.cost == null ? null : row.cost + lot.cost;
    held.set(key, row);
  }

  const prices = new Map<string, number>();
  await mapPool([...new Set([...held.values()].map((row) => row.asset))], 4, async (asset) => {
    const { closes, cash } = await historicalCloses(asset, addDays(today, -7), today, { crypto: true });
    const close = cash ? 1 : closeOn(closes, today)?.close;
    if (close && close > 0) prices.set(asset, close);
  });

  const byAccount = new Map<string, { asset: string; quantity: number; cost: number | null; price: number | null; value: number }[]>();
  for (const row of held.values()) {
    const price = prices.get(row.asset) ?? null;
    const value = price == null ? 0 : round2(row.quantity * price);
    byAccount.set(row.account_id, [...(byAccount.get(row.account_id) ?? []), { ...row, price, value }]);
  }

  const coinbase = (await listAccounts({ include_inactive: true })).find((account) => account.account_id === COINBASE_ID);
  if (byAccount.has(COINBASE_ID) && !coinbase) throw badRequest("The Coinbase account is not in this ledger.");

  for (const [accountId, positions] of byAccount) {
    await sql("delete from positions_snapshots where account_id = $1 and snapshot_date = $2", [accountId, today]);
    await sql("delete from imported_lots where account_id = $1 and source = 'cointracker'", [accountId]);
    for (const position of positions) {
      await sql(
        `insert into positions_snapshots (snapshot_key, snapshot_date, source, account_id, asset, quantity, price, value_usd, cost_basis_usd)
         values ($1, $2, 'cointracker', $3, $4, $5, $6, $7, $8)`,
        [`cointracker|${accountId}|${today}|${position.asset}`, today, accountId, position.asset, position.quantity, position.price, position.value, position.cost],
      );
    }
    const accountLots = lots.filter((lot) => (venue(lot.wallet) === "coinbase" ? COINBASE_ID : krakenId) === accountId);
    for (const lot of accountLots) {
      await sql(
        `insert into imported_lots (lot_key, account_id, asset, acquired, quantity, cost, source)
         values ($1, $2, $3, $4, $5, $6, 'cointracker')
         on conflict (lot_key) do update set quantity = excluded.quantity, cost = excluded.cost, acquired = excluded.acquired`,
        [`cointracker|${lot.id}|${lot.wallet}|${lot.asset}`, accountId, lot.asset, lot.acquired, lot.quantity, lot.cost],
      );
    }
    const holdingsValue = round2(positions.reduce((sum, position) => sum + position.value, 0));
    if (accountId === COINBASE_ID && coinbase) {
      const gap = round2(coinbase.balance - holdingsValue);
      if (Math.abs(gap) > 1) {
        await sql(
          `insert into positions_snapshots (snapshot_key, snapshot_date, source, account_id, asset, asset_name, quantity, price, value_usd, cost_basis_usd)
           values ($1, $2, 'cointracker', $3, 'Unreconciled', 'Unreconciled', null, null, $4, null)`,
          [`cointracker|${accountId}|${today}|Unreconciled`, today, accountId, gap],
        );
      }
    } else if (accountId === krakenId) {
      await setBalance(sql, accountId, today, holdingsValue, "cointracker");
    }
  }

  for (const row of rows) {
    const id = row["Transaction ID"]?.trim();
    if (id) await sql("insert into cointracker_imports (transaction_id) values ($1) on conflict do nothing", [id]);
  }

  return {
    transactions: rows.length,
    lots: lots.length,
    coinbase: byAccount.get(COINBASE_ID)?.map((row) => ({ asset: row.asset, quantity: row.quantity, value: row.value })) ?? [],
    kraken: krakenId ? byAccount.get(krakenId)?.map((row) => ({ asset: row.asset, quantity: row.quantity, value: row.value })) ?? [] : [],
  };
}
