"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useMemo, useState } from "react";
import { AreaChart } from "@/components/charts";
import { AccountSelect } from "@/components/pickers";
import { Badge, Button, Card, CardHead, cn, Empty, Input, Loading, Segmented, Select, Stat, TableCard, td, th } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { formatFull, formatShort } from "@/lib/dates";
import { money, money0, percent, price, quantity, signed, signed0, signedPercent } from "@/lib/format";
import { useStored } from "@/lib/hooks";

const PERIODS = ["2026", "YTD", "1M", "3M", "1Y", "ALL"] as const;
const BENCHES = ["SPY", "QQQ", "BTC", "VTI", "VOO"] as const;
const INVESTED = ["investment", "crypto"];
const gainTone = (n: number | null | undefined) => (n == null || n === 0 ? "text-muted" : n < 0 ? "text-bad" : "text-good");

type Period = (typeof PERIODS)[number];
type Bench = (typeof BENCHES)[number];
type Position = {
  symbol: string; name: string | null; quantity?: number; avg_cost?: number | null; cost_basis?: number | null;
  cost_basis_source?: string; value?: number; unrealized?: number | null; unrealized_pct?: number | null;
  realized?: number; total_return?: number | null; portfolio_weight?: number; history: string; history_note: string | null;
  accounts?: string[]; gain: number; security_return: number | null; benchmark_return: number | null;
  excess_return: number | null; excess_dollars: number | null; excess_bps: number | null;
  actual_worth: number; counterfactual_worth: number | null; counterfactual_gap: number | null; counterfactual_gap_pct: number | null;
  start_value: number; end_value: number; holding_from?: string; holding_to?: string;
};
type Perf = {
  period: string; from: string; to: string; benchmark: string; method: string; note: string;
  portfolio: { return: number | null; months: { month: string; return: number }[]; actual_worth: number; counterfactual_worth: number | null; gap: number | null; gap_pct: number | null; sentence: string };
  benchmarks: { id: string; months: { month: string; return: number | null }[]; ytd: number | null; available: boolean }[];
  months: string[];
  securities: { symbol: string; months: { month: string; return: number }[]; ytd: number | null; note: string }[];
  positions: Position[];
  contributors: { symbol: string; gain: number }[];
  detractors: { symbol: string; gain: number }[];
  leaders: { symbol: string; excess_dollars: number | null; excess_bps: number | null }[];
  laggards: { symbol: string; excess_dollars: number | null; excess_bps: number | null }[];
  timeline: { actual: { date: string; value: number }[]; counterfactual: { date: string; value: number }[]; note: string };
};
type Book = { items: { symbol: string; name: string | null; accounts: string[]; quantity: number; avg_cost: number | null; cost_basis: number | null; cost_basis_source: string; value: number; unrealized: number | null; unrealized_pct: number | null; realized: number; total_return: number | null; portfolio_weight: number; history: string; history_note: string | null }[] };
type Lot = { trade_key: string; date: string | null; side: string; asset: string | null; quantity: number | null; price: number | null; amount: number | null; account_name: string | null; source: string | null };
type Detail = {
  security: Book["items"][number] | null;
  position: Position | null;
  lots: Lot[];
  prices: { date: string; close: number }[];
  price_note: string;
  markers: { index: number; side: "buy" | "sell" }[];
  sentence: string | null;
  benchmark: string;
};

export function Performance({ account, onAccount, symbol, onSymbol }: { account: string; onAccount: (id: string) => void; symbol: string; onSymbol: (symbol: string) => void }) {
  const [period, setPeriod] = useStored<Period>("invest-period", "2026");
  const [benchmark, setBenchmark] = useStored<Bench>("invest-compare", "SPY");
  const { data, error, mutate } = useApi<Perf>(`/investments/performance${qs({ period, account_id: account || undefined, benchmark })}`);
  const book = useApi<Book>(`/investments/securities${qs({ account_id: account || undefined })}`);
  if (symbol) return <SecurityDetail symbol={symbol} period={period} benchmark={benchmark} onBack={() => onSymbol("")} onPeriod={setPeriod} onBenchmark={setBenchmark} />;
  if (!data || !book.data) return <Loading error={error ?? book.error} retry={() => { mutate(); book.mutate(); }} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <AccountSelect label="Account" none="All accounts" kinds={INVESTED} value={account} onChange={onAccount} className="w-44 bg-surface" />
        <Segmented label="Period" value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ value: p, label: p }))} />
        <Select aria-label="Benchmark" value={benchmark} onChange={(e) => setBenchmark(e.target.value as Bench)} className="w-28 bg-surface">
          {BENCHES.map((b) => <option key={b} value={b}>{b}</option>)}
        </Select>
      </div>
      <Card>
        <CardHead title={`${data.period} versus ${data.benchmark}`} sub={`${formatFull(data.from)} to ${formatFull(data.to)}. ${data.note}`} />
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Portfolio return" value={data.portfolio.return == null ? "–" : signedPercent(data.portfolio.return)} hint={data.method === "time_weighted" ? "Time-weighted" : data.method === "unavailable" ? "Not enough history" : "Approximate"} tone={data.portfolio.return != null && data.portfolio.return < 0 ? "bad" : "good"} />
          <Stat label="Positions now" value={money0(data.portfolio.actual_worth)} />
          <Stat label={`Same money in ${data.benchmark}`} value={data.portfolio.counterfactual_worth == null ? "–" : money0(data.portfolio.counterfactual_worth)} />
          <Stat label="Difference" value={data.portfolio.gap == null ? "–" : signed0(data.portfolio.gap)} hint={data.portfolio.gap_pct == null ? undefined : signedPercent(data.portfolio.gap_pct)} tone={data.portfolio.gap != null && data.portfolio.gap < 0 ? "bad" : "good"} />
        </dl>
        <p className="mt-3 text-sm">{data.portfolio.sentence}</p>
        <div className="mt-4">
          <AreaChart
            points={data.timeline.actual.map((p) => ({ label: formatShort(p.date), value: p.value }))}
            guide={data.timeline.counterfactual.map((p) => ({ label: formatShort(p.date), value: p.value }))}
            describe={`Portfolio value and the ${data.benchmark} counterfactual`}
          />
        </div>
        <p className="mt-2 text-[13px] text-muted">Solid line is the portfolio. Dashed comparison is the {data.benchmark} counterfactual. {data.timeline.note}</p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Bars title="Contributors" sub={`Dollar gain over ${data.period}`} rows={data.contributors} onPick={onSymbol} />
        <Bars title="Detractors" sub={`Dollar loss over ${data.period}`} rows={data.detractors} onPick={onSymbol} />
        <Bars title={`Leaders vs ${data.benchmark}`} sub="Contribution to excess return" rows={data.leaders.map((r) => ({ symbol: r.symbol, gain: r.excess_dollars ?? 0 }))} onPick={onSymbol} extra={data.leaders} />
        <Bars title={`Laggards vs ${data.benchmark}`} sub="What dragged versus the benchmark" rows={data.laggards.map((r) => ({ symbol: r.symbol, gain: r.excess_dollars ?? 0 }))} onPick={onSymbol} extra={data.laggards} />
      </div>
      <Heatmap perf={data} onPick={onSymbol} />
      <Positions book={book.data} perf={data} onPick={onSymbol} />
      <Counterfactual perf={data} onPick={onSymbol} />
      <Lots account={account} onPick={onSymbol} />
    </div>
  );
}

function Bars({ title, sub, rows, onPick, extra }: { title: string; sub: string; rows: { symbol: string; gain: number }[]; onPick: (s: string) => void; extra?: { symbol: string; excess_bps: number | null }[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.gain)));
  return (
    <Card>
      <CardHead title={title} sub={sub} />
      {rows.length === 0 ? <p className="text-sm text-muted">Nothing to rank for this period.</p> : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.symbol}>
              <button type="button" className="flex w-full items-center gap-3 text-left text-sm" onClick={() => onPick(r.symbol)}>
                <span className="w-16 shrink-0 font-medium">{r.symbol}</span>
                <span className="h-2 flex-1 rounded-full bg-raised">
                  <span className={cn("block h-2 rounded-full", r.gain < 0 ? "bg-bad" : "bg-good")} style={{ width: `${(Math.abs(r.gain) / max) * 100}%` }} />
                </span>
                <span className={cn("w-24 text-right font-medium", gainTone(r.gain))}>{signed0(r.gain)}</span>
              </button>
              {extra && <p className="pl-16 text-[12px] text-muted">{extra.find((e) => e.symbol === r.symbol)?.excess_bps == null ? "" : `${Math.round(extra.find((e) => e.symbol === r.symbol)!.excess_bps!)} bps of the portfolio`}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function heat(n: number | null | undefined) {
  if (n == null) return undefined;
  const mag = Math.min(1, Math.abs(n) / 0.08);
  return n >= 0 ? `color-mix(in srgb, var(--good) ${Math.round(mag * 55)}%, transparent)` : `color-mix(in srgb, var(--bad) ${Math.round(mag * 55)}%, transparent)`;
}

function Heatmap({ perf, onPick }: { perf: Perf; onPick: (s: string) => void }) {
  const cell = (months: { month: string; return: number | null }[], month: string) => months.find((m) => m.month === month)?.return ?? null;
  const rows = [
    { key: "portfolio", symbol: "Portfolio", months: perf.portfolio.months, ytd: perf.portfolio.return, pick: false },
    ...perf.benchmarks.map((b) => ({ key: `bench-${b.id}`, symbol: b.id, months: b.months, ytd: b.ytd, pick: false })),
    ...perf.securities.map((s) => ({ key: `sec-${s.symbol}`, symbol: s.symbol, months: s.months, ytd: s.ytd, pick: true })),
  ];
  return (
    <Card>
      <CardHead title="Monthly returns" sub="Portfolio months are time-weighted when deposits are recorded. Security and benchmark months are price returns." />
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead><tr><th className={cn(th, "text-left")}> </th>{perf.months.map((m) => <th key={m} className={cn(th, "text-right")}>{m.slice(5)}</th>)}<th className={cn(th, "text-right")}>YTD</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t">
                <td className={td}>{r.pick ? <button type="button" className="font-medium hover:underline" onClick={() => onPick(r.symbol)}>{r.symbol}</button> : <span className="font-medium">{r.symbol}</span>}</td>
                {perf.months.map((m) => {
                  const v = cell(r.months, m);
                  return <td key={m} className={cn(td, "text-right")} style={{ background: heat(v) }}>{v == null ? "–" : signedPercent(v, 0)}</td>;
                })}
                <td className={cn(td, "text-right font-medium", gainTone(r.ytd))}>{r.ytd == null ? "–" : signedPercent(r.ytd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Positions({ book, perf, onPick }: { book: Book; perf: Perf; onPick: (s: string) => void }) {
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: "value", desc: true });
  const rows = useMemo(() => {
    const list = book.items.map((s) => ({ ...s, ...(perf.positions.find((p) => p.symbol === s.symbol) ?? {}) }));
    return [...list].sort((a, b) => {
      const x = (a as Record<string, unknown>)[sort.key];
      const y = (b as Record<string, unknown>)[sort.key];
      if (x == null || y == null) return x === y ? 0 : x == null ? 1 : -1;
      return (typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y))) * (sort.desc ? -1 : 1);
    });
  }, [book, perf, sort]);
  const cols = [
    ["symbol", "Security"], ["quantity", "Shares"], ["avg_cost", "Avg cost"], ["value", "Value"],
    ["unrealized", "Unrealized"], ["realized", "Realized"], ["total_return", "Total return"], ["portfolio_weight", "%"],
    ["security_return", "Return"], ["benchmark_return", perf.benchmark], ["excess_dollars", "Vs bench"],
  ] as const;
  return (
    <TableCard label="Positions">
      <thead className="border-b"><tr>
        {cols.map(([key, label]) => (
          <th key={key} className={cn(th, key !== "symbol" && "text-right")}>
            <button type="button" className="inline-flex items-center gap-1" onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== "symbol" })}>
              {label}{sort.key === key && (sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />)}
            </button>
          </th>
        ))}
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.symbol} className="border-b last:border-0 hover:bg-raised/40">
            <td className={td}>
              <button type="button" className="font-medium hover:underline" onClick={() => onPick(r.symbol)}>{r.symbol}</button>
                <span className="block text-[12px] text-muted">{r.cost_basis_source === "broker" ? "Cost basis from broker" : r.history === "partial" ? "History partial" : r.name}</span>
                <span className="mt-1 block text-[12px] text-muted md:hidden">{money(r.value)} · {r.unrealized == null ? "no cost basis" : signed(r.unrealized)} · {percent(r.portfolio_weight)}</span>
            </td>
            <td className={cn(td, "text-right")}>{quantity(r.quantity)}</td>
            <td className={cn(td, "text-right")}>{r.avg_cost == null ? "–" : price(r.avg_cost)}</td>
            <td className={cn(td, "text-right font-medium")}>{money(r.value)}</td>
            <td className={cn(td, "text-right", gainTone(r.unrealized))}>{r.unrealized == null ? "–" : signed(r.unrealized)}<span className="block text-[12px]">{r.unrealized_pct != null && signedPercent(r.unrealized_pct)}</span></td>
            <td className={cn(td, "text-right", gainTone(r.realized))}>{signed(r.realized)}</td>
            <td className={cn(td, "text-right", gainTone(r.total_return))}>{r.total_return == null ? "–" : signed(r.total_return)}</td>
            <td className={cn(td, "text-right text-muted")}>{percent(r.portfolio_weight)}</td>
            <td className={cn(td, "text-right", gainTone(r.security_return))}>{r.security_return == null ? "–" : signedPercent(r.security_return)}</td>
            <td className={cn(td, "text-right text-muted")}>{r.benchmark_return == null ? "–" : signedPercent(r.benchmark_return)}</td>
            <td className={cn(td, "text-right", gainTone(r.excess_dollars))}>{r.excess_dollars == null ? "–" : signed0(r.excess_dollars)}<span className="block text-[12px] text-muted">{r.excess_bps == null ? "" : `${Math.round(r.excess_bps)} bps`}</span></td>
          </tr>
        ))}
      </tbody>
    </TableCard>
  );
}

function Counterfactual({ perf, onPick }: { perf: Perf; onPick: (s: string) => void }) {
  return (
    <Card>
      <CardHead title={`What if it had gone into ${perf.benchmark}`} sub="Each buy and sell is replayed at the same date and dollar amount. A position with no trades uses its opening value as a starting buy." />
      <TableCard label="Counterfactual">
        <thead className="border-b"><tr>
          <th className={th}>Security</th><th className={cn(th, "hidden text-right md:table-cell")}>Actual</th><th className={cn(th, "hidden text-right md:table-cell")}>{perf.benchmark}</th>
          <th className={cn(th, "hidden text-right md:table-cell")}>Difference</th><th className={cn(th, "hidden text-right md:table-cell")}>%</th>
        </tr></thead>
        <tbody>
          {perf.positions.map((r) => (
            <tr key={r.symbol} className="border-b last:border-0">
              <td className={td}>
                <button type="button" className="font-medium hover:underline" onClick={() => onPick(r.symbol)}>{r.symbol}</button>
                {r.history_note && <span className="block text-[12px] text-muted">{r.history_note}</span>}
                <span className="mt-1 block text-[12px] md:hidden">{money(r.actual_worth)} now, {r.counterfactual_worth == null ? "–" : money(r.counterfactual_worth)} in {perf.benchmark}{r.counterfactual_gap == null ? "" : `, ${signed(r.counterfactual_gap)}`}</span>
              </td>
              <td className={cn(td, "hidden text-right md:table-cell")}>{money(r.actual_worth)}</td>
              <td className={cn(td, "hidden text-right md:table-cell")}>{r.counterfactual_worth == null ? "–" : money(r.counterfactual_worth)}</td>
              <td className={cn(td, "hidden text-right md:table-cell", gainTone(r.counterfactual_gap))}>{r.counterfactual_gap == null ? "–" : signed(r.counterfactual_gap)}</td>
              <td className={cn(td, "hidden text-right md:table-cell", gainTone(r.counterfactual_gap_pct))}>{r.counterfactual_gap_pct == null ? "–" : signedPercent(r.counterfactual_gap_pct)}</td>
            </tr>
          ))}
        </tbody>
      </TableCard>
    </Card>
  );
}

function Lots({ account, onPick, symbol }: { account: string; onPick: (s: string) => void; symbol?: string }) {
  const [search, setSearch] = useState("");
  const [side, setSide] = useState("");
  const [sort, setSort] = useState<{ key: keyof Lot; desc: boolean }>({ key: "date", desc: true });
  const path = symbol ? `/investments/securities/${encodeURIComponent(symbol)}/lots` : "/investments/lots";
  const { data, error, mutate } = useApi<{ items: Lot[] }>(`${path}${qs({ account_id: account || undefined, side: side || undefined, search: symbol ? undefined : search || undefined })}`);
  const items = useMemo(() => {
    const list = (data?.items ?? []).filter((t) => !search || [t.asset, t.account_name, t.side].some((v) => (v ?? "").toLowerCase().includes(search.toLowerCase())));
    return [...list].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (x == null || y == null) return x === y ? 0 : x == null ? 1 : -1;
      return (typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y))) * (sort.desc ? -1 : 1);
    });
  }, [data, search, sort]);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const cols: { key: keyof Lot; label: string; right?: boolean }[] = [
    { key: "date", label: "Date" }, { key: "side", label: "Side" }, { key: "asset", label: "Security" },
    { key: "quantity", label: "Shares", right: true }, { key: "price", label: "Price", right: true },
    { key: "amount", label: "Amount", right: true }, { key: "account_name", label: "Account" },
  ];
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input type="search" aria-label="Filter lots" placeholder="Filter lots" value={search} onChange={(e) => setSearch(e.target.value)} className="w-44 bg-surface" />
        <Select aria-label="Side" value={side} onChange={(e) => setSide(e.target.value)} className="w-28 bg-surface">
          <option value="">Buys and sells</option><option value="buy">Buys</option><option value="sell">Sells</option>
        </Select>
      </div>
      {items.length === 0 ? <Card><Empty title="No buys or sells">History stays empty when the ledger has no trades. Nothing is invented.</Empty></Card> : (
        <TableCard label="Lots">
          <thead className="border-b"><tr>{cols.map((c) => (
            <th key={c.key} className={cn(th, c.right && "text-right")}>
              <button type="button" className="inline-flex items-center gap-1" onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : true })}>{c.label}</button>
            </th>
          ))}</tr></thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.trade_key} className="border-b last:border-0">
                <td className={cn(td, "text-muted")}>{t.date ? formatFull(t.date) : "–"}</td>
                <td className={td}><Badge tone={t.side === "buy" ? "accent" : "good"}>{t.side}</Badge></td>
                <td className={td}><button type="button" className="font-medium hover:underline" onClick={() => t.asset && onPick(t.asset)}>{t.asset}</button></td>
                <td className={cn(td, "text-right")}>{quantity(t.quantity)}</td>
                <td className={cn(td, "text-right")}>{t.price == null ? "–" : price(t.price)}</td>
                <td className={cn(td, "text-right font-medium")}>{t.amount == null ? "–" : money(t.amount)}</td>
                <td className={cn(td, "text-muted")}>{t.account_name}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
    </div>
  );
}

function SecurityDetail({ symbol, period, benchmark, onBack, onPeriod, onBenchmark }: { symbol: string; period: Period; benchmark: Bench; onBack: () => void; onPeriod: (p: Period) => void; onBenchmark: (b: Bench) => void }) {
  const { data, error, mutate } = useApi<Detail>(`/investments/securities/${encodeURIComponent(symbol)}${qs({ period, benchmark })}`);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const s = data.security;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onBack}>All securities</Button>
        <Segmented label="Period" value={period} onChange={onPeriod} options={PERIODS.map((p) => ({ value: p, label: p }))} />
        <Select aria-label="Benchmark" value={benchmark} onChange={(e) => onBenchmark(e.target.value as Bench)} className="w-28 bg-surface">
          {BENCHES.map((b) => <option key={b} value={b}>{b}</option>)}
        </Select>
      </div>
      <Card>
        <CardHead title={symbol} sub={s?.history_note ?? s?.name ?? "No current position"} />
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Shares" value={quantity(s?.quantity)} />
          <Stat label="Avg cost" value={s?.avg_cost == null ? "–" : price(s.avg_cost)} hint={s?.cost_basis_source === "broker" ? "Cost basis from broker" : undefined} />
          <Stat label="Value" value={money(s?.value)} />
          <Stat label="Unrealized" value={s?.unrealized == null ? "–" : signed(s.unrealized)} hint={s?.unrealized_pct == null ? undefined : signedPercent(s.unrealized_pct)} tone={s?.unrealized != null && s.unrealized < 0 ? "bad" : "good"} />
        </dl>
        <div className="mt-4">
          <AreaChart
            points={data.prices.map((p) => ({ label: formatShort(p.date), value: p.close }))}
            markers={data.markers}
            format={(n) => price(n)}
            describe={`${symbol} price with buys and sells`}
          />
        </div>
        <p className="mt-2 text-[13px] text-muted">{data.price_note} Marks on the line are the recorded buys and sells.</p>
      </Card>
      {data.position && (
        <Card>
          <CardHead title={`Versus ${data.benchmark}`} sub={`${data.position.holding_from ?? ""} to ${data.position.holding_to ?? ""}`} />
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="This security" value={data.position.security_return == null ? "–" : signedPercent(data.position.security_return)} />
            <Stat label={data.benchmark} value={data.position.benchmark_return == null ? "–" : signedPercent(data.position.benchmark_return)} />
            <Stat label="Excess" value={data.position.excess_dollars == null ? "–" : signed0(data.position.excess_dollars)} hint={data.position.excess_bps == null ? undefined : `${Math.round(data.position.excess_bps)} bps`} tone={data.position.excess_dollars != null && data.position.excess_dollars < 0 ? "bad" : "good"} />
            <Stat label={`In ${data.benchmark}`} value={data.position.counterfactual_worth == null ? "–" : money0(data.position.counterfactual_worth)} hint={data.position.actual_worth == null ? undefined : `Actual ${money0(data.position.actual_worth)}`} />
          </dl>
          {data.sentence && <p className="mt-3 text-sm">{data.sentence}</p>}
          {data.position.history_note && <p className="mt-2 text-sm text-muted">{data.position.history_note}</p>}
        </Card>
      )}
      <Lots account="" onPick={() => undefined} symbol={symbol} />
    </div>
  );
}
