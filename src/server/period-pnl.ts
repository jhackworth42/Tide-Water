import { investPeriodStart, pricePnl, type InvestPeriod, type PnlQuality } from "@/lib/invest-period";
import { addDays } from "@/lib/dates";
import { sql } from "./db";
import { getHoldings } from "./investments";
import { importedLots } from "./lot-import";
import { beforeHistoryLabel, lotSummary, residualLot } from "./residual-lot";
import { balanceSeriesFrom } from "./networth";
import { closeOn, historicalCloses, mapPool } from "./prices";
import { getToday, round2 } from "./settings";

export type Driver = {
  asset: string;
  name: string | null;
  amount: number;
  quality: PnlQuality;
};

const CASH = /^(CASH|USD|USDC|USDT|USDH|USDT0|USDE)$/i;

export async function getPeriodPnl(period: InvestPeriod, accountId?: string) {
  const today = await getToday();
  const start = investPeriodStart(period, today);
  const holdings = await getHoldings(accountId ? { account_id: accountId } : {});
  const series = await balanceSeriesFrom(start, ["investment", "crypto"], today);
  const points = series.points.map((p) => ({ date: p.date, value: p.net }));

  if (period === "ALL") {
    const known = holdings.filter((h) => h.gain != null);
    const amount = known.length ? round2(known.reduce((s, h) => s + (h.gain ?? 0), 0)) : null;
    const cost = known.reduce((s, h) => s + (h.cost_basis ?? 0), 0);
    return {
      period,
      from: null,
      to: today,
      amount,
      pct: amount != null && cost > 0 ? amount / cost : null,
      quality: known.length === 0 ? "missing" as const : known.length < holdings.length ? "approximate" as const : "cost" as const,
      missing: holdings.filter((h) => h.gain == null).map((h) => h.asset),
      approximate: known.length < holdings.length ? holdings.filter((h) => h.gain == null).map((h) => h.asset) : [],
      drivers: driversOf(holdings.flatMap((h) => h.gain == null ? [] : [{ asset: h.asset, name: h.asset_name, amount: h.gain, quality: "cost" as const }])),
      points,
      note: known.length === holdings.length ? "Since purchase, from cost basis." : "Since purchase, for holdings with a cost basis.",
    };
  }

  const from = start!;
  const trades = await sql<{ account_id: string | null; asset: string | null; quantity: number | null }>(
    `select account_id, asset, quantity from trades
     where not coalesce(excluded, false) and not coalesce(is_cash_sweep, false)
       and trade_date > $1 and trade_date <= $2
       and ($3::varchar is null or account_id = $3)`,
    [from, today, accountId ?? null],
  );
  const changed = new Set(trades.map((t) => `${t.account_id ?? ""}|${(t.asset ?? "").toUpperCase()}`));
  const snapshots = await sql<{ account_id: string | null; asset: string; snapshot_date: string; quantity: number | null; value_usd: number | null }>(
    `select account_id, asset, snapshot_date, quantity, value_usd from positions_snapshots
     where snapshot_date <= $1 and ($2::varchar is null or account_id = $2)
     order by snapshot_date`,
    [today, accountId ?? null],
  );

  const priced = await mapPool(holdings, 4, async (h) => {
    if (CASH.test(h.asset) || h.asset_class === "Cash") {
      return { asset: h.asset, name: h.asset_name, amount: 0, quality: "prices" as const };
    }
    const crypto = h.asset_class === "Crypto" || h.asset_class === "Perps";
    const history = await historicalCloses(h.asset, addDays(from, -7), today, { crypto });
    const startClose = closeOn(history.closes.filter((c) => c.date <= from), from)?.close ?? null;
    const endClose = h.price ?? closeOn(history.closes, today)?.close ?? null;
    const moved = changed.has(`${h.account_id ?? ""}|${h.asset.toUpperCase()}`);
    const price = pricePnl(h.quantity, startClose, endClose, moved || history.approximated);
    if (price) return { asset: h.asset, name: h.asset_name, amount: round2(price.amount), quality: price.quality };

    const mine = snapshots.filter((s) => s.account_id === h.account_id && s.asset.toUpperCase() === h.asset.toUpperCase());
    const before = [...mine].reverse().find((s) => s.snapshot_date <= from);
    const latest = mine.at(-1);
    if (before && latest && before.snapshot_date < latest.snapshot_date && before.value_usd != null && latest.value_usd != null) {
      return { asset: h.asset, name: h.asset_name, amount: round2(latest.value_usd - before.value_usd), quality: "approximate" as const };
    }
    return { asset: h.asset, name: h.asset_name, amount: null, quality: "missing" as const };
  });

  const known = priced.filter((d) => d.amount != null);
  const amount = known.length ? round2(known.reduce((s, d) => s + (d.amount ?? 0), 0)) : null;
  const startValue = points[0]?.value ?? 0;
  const qualities = new Set(known.map((d) => d.quality));
  const quality: PnlQuality = known.length === 0 ? "missing"
    : known.length < priced.length || qualities.has("approximate") ? "approximate"
    : "prices";
  return {
    period,
    from,
    to: today,
    amount,
    pct: amount != null && startValue > 0 ? amount / startValue : null,
    quality,
    missing: priced.filter((d) => d.quality === "missing").map((d) => d.asset),
    approximate: priced.filter((d) => d.quality === "approximate").map((d) => d.asset),
    drivers: driversOf(known.map((d) => ({ asset: d.asset, name: d.name, amount: d.amount ?? 0, quality: d.quality }))),
    points,
    note: quality === "prices" ? "From daily closes and the shares held now."
      : quality === "approximate" ? "Approximate: a snapshot, a changed share count, or a mapped price."
      : "No price history or earlier snapshot for this period.",
  };
}

function driversOf(rows: Driver[]) {
  const by = new Map<string, Driver>();
  for (const row of rows) {
    const prev = by.get(row.asset);
    if (!prev) by.set(row.asset, { ...row });
    else {
      prev.amount = round2(prev.amount + row.amount);
      if (row.quality === "missing" || (row.quality === "approximate" && prev.quality === "prices")) prev.quality = row.quality;
    }
  }
  return [...by.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

export async function openLots(asset: string, accountId?: string) {
  const trades = await sql<{ trade_date: string | null; side: string | null; raw_type: string | null; quantity: number | null; price: number | null; notional_usd: number | null; fee: number | null; account_id: string | null; account_name: string | null }>(
    `select trade_date, side, raw_type, quantity, price, notional_usd, fee, account_id, account_name from trades
     where not coalesce(excluded, false) and not coalesce(is_cash_sweep, false)
       and upper(asset) = upper($1) and ($2::varchar is null or account_id = $2)
     order by trade_date nulls last, trade_key`,
    [asset, accountId ?? null],
  );
  const books = new Map<string, { date: string | null; qty: number; cost: number; account: string | null }[]>();
  for (const t of trades) {
    const qty = Math.abs(t.quantity ?? 0);
    if (!qty) continue;
    const key = t.account_id ?? "";
    const book = books.get(key) ?? [];
    const side = `${t.side ?? ""} ${t.raw_type ?? ""}`;
    if (/sell|sold/i.test(side) || ((t.quantity ?? 0) < 0 && !/buy/i.test(side))) {
      let left = qty;
      while (left > 1e-8 && book.length) {
        const lot = book[0];
        const take = Math.min(left, lot.qty);
        lot.cost -= lot.cost * (take / lot.qty);
        lot.qty -= take;
        left -= take;
        if (lot.qty <= 1e-8) book.shift();
      }
    } else {
      const cost = Math.abs(t.notional_usd ?? 0) || qty * (t.price ?? 0);
      book.push({ date: t.trade_date, qty, cost: cost + Math.abs(t.fee ?? 0), account: t.account_name });
    }
    books.set(key, book);
  }
  const holdings = (await getHoldings({ ...(accountId ? { account_id: accountId } : {}) }))
    .filter((holding) => holding.asset.toUpperCase() === asset.toUpperCase());
  const price = holdings.find((holding) => holding.price != null)?.price ?? null;
  const items = [];
  for (const holding of holdings) {
    const imported = holding.account_id ? await importedLots(holding.account_id, asset) : [];
    const importedQty = imported.reduce((sum, lot) => sum + lot.quantity, 0);
    const useImport = imported.length > 0 && holding.quantity != null && Math.abs(importedQty - holding.quantity) / holding.quantity < 0.02;
    const known = useImport
      ? imported.map((lot) => ({ date: lot.acquired, account_name: holding.account_name, quantity: lot.quantity, cost: lot.cost ?? 0, estimated: false, label: null as string | null }))
      : (books.get(holding.account_id ?? "") ?? []).filter((lot) => lot.qty > 1e-8).map((lot) => ({
        date: lot.date, account_name: lot.account, quantity: lot.qty, cost: lot.cost, estimated: false, label: null as string | null,
      }));
    const historyStart = known.map((lot) => lot.date).filter((date): date is string => Boolean(date)).sort()[0] ?? null;
    const residual = useImport ? null : residualLot(holding.quantity ?? 0, holding.cost_basis, known.map((lot) => ({ quantity: lot.quantity, cost: lot.cost })));
    const rows = residual
      ? [...known, { date: null, account_name: holding.account_name, quantity: residual.quantity, cost: residual.cost ?? 0, estimated: true, label: beforeHistoryLabel(historyStart), basis_unknown: residual.basis_unknown, average: residual.average }]
      : known;
    for (const lot of rows) {
      const basisUnknown = "basis_unknown" in lot && lot.basis_unknown;
      const value = price == null ? null : round2(lot.quantity * price);
      items.push({
        date: lot.date,
        label: lot.label,
        account_name: lot.account_name,
        quantity: lot.quantity,
        cost_basis: basisUnknown ? null : round2(lot.cost),
        average: lot.quantity ? (basisUnknown ? null : lot.cost / lot.quantity) : null,
        value,
        gain: value == null || basisUnknown ? null : round2(value - lot.cost),
        estimated: lot.estimated,
        basis_unknown: Boolean(basisUnknown),
      });
    }
  }
  items.sort((a, b) => (a.gain ?? 0) - (b.gain ?? 0));
  const recent = items.filter((lot) => !lot.estimated);
  const earlier = items.find((lot) => lot.estimated) ?? null;
  return {
    asset: asset.toUpperCase(),
    price,
    items,
    covered: items.length > 0,
    summary: lotSummary(recent, earlier),
    quantity: items.reduce((sum, lot) => sum + lot.quantity, 0),
    cost_basis: items.some((lot) => lot.cost_basis == null) ? null : round2(items.reduce((sum, lot) => sum + (lot.cost_basis ?? 0), 0)),
    gain: items.some((lot) => lot.gain == null) ? null : round2(items.reduce((sum, lot) => sum + (lot.gain ?? 0), 0)),
  };
}
