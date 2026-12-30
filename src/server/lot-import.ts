import { createHash } from "node:crypto";
import { badRequest } from "./errors";
import { sql } from "./db";

export type ImportedLot = { account_id: string; asset: string; acquired: string | null; quantity: number; cost: number | null };

const money = (value: string | undefined) => {
  if (value == null) return null;
  const cleaned = value.replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (!cleaned || cleaned === "--") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

function isoDate(value: string | undefined) {
  if (!value) return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  const named = text.match(/^([A-Za-z]{3})-(\d{1,2})-(\d{4})$/);
  if (named) {
    const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(named[1].toLowerCase());
    if (month >= 0) return `${named[3]}-${String(month + 1).padStart(2, "0")}-${named[2].padStart(2, "0")}`;
  }
  return null;
}

function rowsOf(csv: string) {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  const headerAt = lines.findIndex((line) => /date acquired|activity date|symbol|instrument/i.test(line));
  if (headerAt < 0) throw badRequest("That file has no lot or activity header.");
  const headers = split(lines[headerAt]).map((header) => header.trim().toLowerCase());
  return lines.slice(headerAt + 1).map((line) => {
    const cells = split(line);
    return Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? ""]));
  });
}

function split(line: string) {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { cells.push(current); current = ""; }
    else current += char;
  }
  cells.push(current);
  return cells;
}

/** Fidelity unrealized gain/loss or open-lot export, and Robinhood activity. */
export function parseLotCsv(csv: string, accountId: string, filename = ""): { lots: ImportedLot[]; trades: { trade_date: string; asset: string; side: string; quantity: number; price: number | null; notional_usd: number | null }[] } {
  const rows = rowsOf(csv);
  const symbolFromName = filename.toUpperCase().match(/\b([A-Z]{1,5})\b/)?.[1] ?? null;
  const lots: ImportedLot[] = [];
  const trades: { trade_date: string; asset: string; side: string; quantity: number; price: number | null; notional_usd: number | null }[] = [];
  for (const row of rows) {
    const acquired = isoDate(row["date acquired"] || row["acquired"] || row["date"]);
    const asset = (row.symbol || row.instrument || symbolFromName || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
    const quantity = money(row.quantity);
    const cost = money(row["cost basis"] || row["cost basis total"] || row["total cost basis"]);
    if (acquired && asset && quantity && quantity > 0 && (row["date acquired"] || row.acquired)) {
      lots.push({ account_id: accountId, asset, acquired, quantity, cost });
      continue;
    }
    const code = (row["trans code"] || row.side || "").toLowerCase();
    const date = isoDate(row["activity date"] || row["trade date"]);
    if (date && asset && quantity && quantity > 0 && /^(buy|sell)$/.test(code)) {
      trades.push({
        trade_date: date,
        asset,
        side: code,
        quantity,
        price: money(row.price),
        notional_usd: money(row.amount),
      });
    }
  }
  if (lots.length === 0 && trades.length === 0) throw badRequest("No lots or buys were found in that file.");
  return { lots, trades };
}

export async function importLotCsv(input: { csv: string; account_id: string; filename?: string }) {
  const parsed = parseLotCsv(input.csv, input.account_id, input.filename ?? "");
  for (const lot of parsed.lots) {
    const lotKey = createHash("sha1").update(`${lot.account_id}|${lot.asset}|${lot.acquired}|${lot.quantity}|${lot.cost}`).digest("hex");
    await sql(
      `insert into imported_lots (lot_key, account_id, asset, acquired, quantity, cost, source)
       values ($1, $2, $3, $4, $5, $6, 'csv')
       on conflict (lot_key) do update set quantity = excluded.quantity, cost = excluded.cost`,
      [lotKey, lot.account_id, lot.asset, lot.acquired, lot.quantity, lot.cost],
    );
  }
  let tradesAdded = 0;
  for (const trade of parsed.trades) {
    const existing = await sql<{ n: number }>(
      `select count(*)::int as n from trades
       where account_id = $1 and trade_date = $2 and upper(asset) = $3 and lower(side) = $4 and abs(quantity) = $5`,
      [input.account_id, trade.trade_date, trade.asset, trade.side, trade.quantity],
    );
    if (existing[0]?.n) continue;
    const tradeKey = createHash("sha1").update(`csv|${input.account_id}|${trade.trade_date}|${trade.asset}|${trade.side}|${trade.quantity}|${trade.notional_usd}`).digest("hex");
    await sql(
      `insert into trades (trade_key, source, account_id, trade_date, asset, side, quantity, price, notional_usd, raw_type)
       values ($1, 'csv', $2, $3, $4, $5, $6, $7, $8, 'csv import')
       on conflict (trade_key) do nothing`,
      [tradeKey, input.account_id, trade.trade_date, trade.asset, trade.side, trade.quantity, trade.price, trade.notional_usd == null ? null : Math.abs(trade.notional_usd)],
    );
    tradesAdded += 1;
  }
  return { lots: parsed.lots.length, trades_added: tradesAdded };
}

export async function importedLots(accountId: string, asset: string) {
  return sql<{ acquired: string | null; quantity: number; cost: number | null }>(
    `select acquired::text as acquired, quantity, cost from imported_lots
     where account_id = $1 and upper(asset) = upper($2) order by acquired nulls last`,
    [accountId, asset],
  );
}
