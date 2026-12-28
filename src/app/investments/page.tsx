"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { AreaChart, Donut, PALETTE } from "@/components/charts";
import { AccountSelect } from "@/components/pickers";
import { WalletStrip } from "@/components/wallets";
import { Badge, Button, Card, CardHead, cn, Empty, Input, Loading, PageHead, Segmented, Select, Stat, Switch, TableCard, td, th } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { formatFull, formatShort, RANGES, type Range } from "@/lib/dates";
import { money, money0, percent, price, quantity, signed, signed0, signedPercent, titleCase } from "@/lib/format";
import { useQuery, useStored } from "@/lib/hooks";
import type { AccountCoverage, CashFlow, getPortfolio, Holding, Trade } from "@/server/investments";
import { Performance } from "./performance";

const TABS = [
  { value: "overview", label: "Overview" }, { value: "holdings", label: "Holdings" },
  { value: "performance", label: "Performance" },
  { value: "trades", label: "Trades" }, { value: "cash-flows", label: "Income" },
] as const;
type Tab = (typeof TABS)[number]["value"];
const INVESTED = ["investment", "crypto"];
const gainTone = (n: number | null) => (n === null || n === 0 ? "text-muted" : n < 0 ? "text-bad" : "text-good");
const BENCHES = [
  { id: "", label: "No benchmark" },
  { id: "VOO", label: "S&P 500" },
  { id: "VTI", label: "VTI" },
  { id: "BTC", label: "Bitcoin" },
  { id: "VXUS", label: "VXUS" },
  { id: "BND", label: "BND" },
  { id: "QQQ", label: "QQQ" },
  { id: "ETH", label: "ETH" },
] as const;

export default function InvestmentsPage() {
  const [params, setQuery] = useQuery();
  const tab = TABS.find((t) => t.value === params.get("tab"))?.value ?? "overview";
  const account = params.get("account") ?? "";
  const setAccount = (account_id: string) => setQuery({ account: account_id || null });
  return (
    <>
      <PageHead title="Investments">
        <Segmented<Tab> label="Section" value={tab} onChange={(v) => setQuery({ tab: v === "overview" ? null : v })} options={[...TABS]} />
      </PageHead>
      <WalletStrip />
      {tab === "overview" ? <Portfolio account={account} onAccount={setAccount} />
        : tab === "holdings" ? <Holdings account={account} onAccount={setAccount} />
        : tab === "performance" ? <Performance account={account} onAccount={setAccount} symbol={params.get("symbol") ?? ""} onSymbol={(symbol) => setQuery({ tab: "performance", symbol: symbol || null })} />
        : tab === "trades" ? <Trades account={account} onAccount={setAccount} />
        : <CashFlows account={account} onAccount={setAccount} />}
    </>
  );
}

function Portfolio({ account, onAccount }: { account: string; onAccount: (id: string) => void }) {
  const [range, setRange] = useStored<Range>("range", "6M");
  const [benchmark, setBenchmark] = useStored<(typeof BENCHES)[number]["id"]>("invest-benchmark", "VOO");
  const [mode, setMode] = useStored<"balance" | "return">("invest-mode", "balance");
  const [split, setSplit] = useState<"by_class" | "by_sector" | "by_account" | "by_asset">("by_class");
  const [at, setAt] = useState<number | null>(null);
  const { data: p, error, mutate } = useApi<Awaited<ReturnType<typeof getPortfolio>>>(`/investments${qs({ range, account_id: account || undefined, benchmark: benchmark || undefined })}`);
  if (!p) return <Loading error={error} retry={() => mutate()} />;
  if (p.total_value === 0 && p.accounts.length === 0) {
    return <Card><Empty title="No investment accounts yet">Add one under Accounts, track a crypto wallet above, or push positions from your sync script.</Empty></Card>;
  }
  const point = at === null ? null : p.points[Math.min(at, p.points.length - 1)];
  const indexed = p.benchmark?.points ?? [];
  const start = p.points[0]?.value ?? 0;
  const chartPoints = mode === "return" && indexed.length > 1
    ? indexed.map((x) => ({ label: formatShort(x.date), value: x.portfolio }))
    : mode === "return" && start > 0
      ? p.points.map((x) => ({ label: formatShort(x.date), value: (x.value / start) * 100 }))
      : p.points.map((x) => ({ label: formatShort(x.date), value: x.value }));
  const compare = mode === "return" && indexed.length > 1 ? indexed.map((x) => ({ label: formatShort(x.date), value: x.benchmark })) : undefined;
  const all = p.allocation[split] ?? [];
  const top = all.slice(0, 8);
  const rest = all.slice(8);
  const slices = [...top, ...(rest.length ? [{ key: "rest", label: `${rest.length} more`, value: rest.reduce((s, x) => s + x.value, 0), share: rest.reduce((s, x) => s + x.share, 0) }] : [])]
    .map((s, i) => ({ ...s, color: PALETTE[i % PALETTE.length] }));
  const gaps = p.accounts.filter((a) => a.coverage === "partial" || a.coverage === "balance_only");
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-muted">Portfolio value{point && ` on ${formatFull(point.date)}`}</p>
            <p className="text-4xl font-semibold tracking-tight">{money0(point?.value ?? p.total_value)}</p>
            <p className={cn("mt-1 text-sm font-medium", gainTone(p.day_change))}>
              {p.day_change === null ? "No prior balance" : `${signed0(p.day_change)} (${signedPercent(p.day_change_pct)}) today`}
            </p>
            <p className={cn("mt-1 text-sm font-medium", gainTone(p.range_change))}>
              {signed0(p.range_change)} ({signedPercent(p.range_change_pct)}) <span className="font-normal text-muted">{p.points[0] ? `since ${formatShort(p.points[0].date)}, deposits included` : "no history yet"}</span>
            </p>
            {p.benchmark && p.benchmark.change_pct !== null && (
              <p className="mt-1 text-sm text-muted">{p.benchmark.label}: {signedPercent(p.benchmark.change_pct)} over this range. Portfolio {signedPercent(p.benchmark.portfolio_pct)}.</p>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <AccountSelect label="Account" none="All accounts" kinds={INVESTED} value={account} onChange={onAccount} className="w-44 bg-surface" />
            <Select aria-label="Benchmark" value={benchmark} onChange={(e) => setBenchmark(e.target.value as typeof benchmark)} className="w-40 bg-surface">
              {BENCHES.map((b) => <option key={b.id || "none"} value={b.id}>{b.label}</option>)}
            </Select>
            <Segmented label="Chart" value={mode} onChange={setMode} options={[{ value: "balance", label: "Balance" }, { value: "return", label: "Return" }]} />
            <Segmented label="Range" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
          </div>
        </div>
        <div className="mt-4"><AreaChart points={chartPoints} compare={compare} onHover={setAt} format={mode === "return" ? (n) => n.toFixed(0) : undefined} describe={mode === "return" ? "Portfolio return indexed to 100" : "Portfolio value over time"} /></div>
        <dl className="mt-4 grid grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4">
          <Stat label="Day" value={p.day_change === null ? "–" : signed0(p.day_change)} tone={p.day_change !== null && p.day_change < 0 ? "bad" : "good"} />
          <Stat label="Unrealized" value={signed0(p.unrealized_gain)} hint={signedPercent(p.unrealized_gain_pct)} tone={p.unrealized_gain < 0 ? "bad" : "good"} />
          <Stat label="Realized" value={signed0(p.realized_gain)} hint={p.realized_unmatched_sells ? `${p.realized_unmatched_sells} sells unmatched` : `${p.realized_matched_sells} sells matched`} tone={p.realized_gain < 0 ? "bad" : undefined} />
          <Stat label="Income this year" value={money0(p.income_ytd)} hint={`${money0(p.income_total)} all time`} />
        </dl>
      </Card>

      {gaps.length > 0 && (
        <Card>
          <CardHead title="Holdings do not cover every balance" sub={`${money0(p.holdings_value)} in listed positions, ${money0(p.unallocated)} still unallocated. The portfolio total uses account balances.`} />
          <ul>
            {gaps.map((a) => (
              <li key={a.account_id} className="flex flex-wrap items-baseline justify-between gap-2 border-t py-2 text-sm">
                <button type="button" className="font-medium hover:underline" onClick={() => onAccount(a.account_id)}>{a.name}</button>
                <span className="text-muted">
                  {a.coverage === "balance_only"
                    ? `Balance only, ${money(a.balance)}. No holdings loaded.`
                    : `${money(a.holdings_value)} in holdings, ${money(a.unallocated)} unallocated of ${money(a.balance)}.`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHead title="Accounts" sub="Pick one to drill in" />
        <ul>
          {p.accounts.map((a) => <AccountRow key={a.account_id} account={a} active={account === a.account_id} onPick={() => onAccount(account === a.account_id ? "" : a.account_id)} />)}
        </ul>
      </Card>

      {p.movers.length > 0 && (
        <Card>
          <CardHead title="Top movers" sub="Change since the previous snapshot" />
          <ul>
            {p.movers.map((m) => (
              <li key={`${m.asset}-${m.account_name}`} className="flex items-center gap-3 border-t py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{m.asset_name || m.asset}<span className="text-muted"> · {m.account_name}</span></span>
                <span className={cn("font-medium", gainTone(m.change))}>{signed(m.change ?? 0)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHead title="Allocation" action={
          <Segmented label="Group by" value={split} onChange={setSplit} options={[
            { value: "by_class", label: "Class" }, { value: "by_sector", label: "Sector" },
            { value: "by_account", label: "Account" }, { value: "by_asset", label: "Asset" },
          ]} />
        } />
        {slices.length === 0 ? <Empty title="Nothing to allocate yet" /> : (
          <div className="flex flex-col items-center gap-6 sm:flex-row">
            <Donut slices={slices} size={184} describe="Allocation"><span className="text-lg font-semibold">{money0(p.total_value)}</span></Donut>
            <ul className="w-full min-w-0 flex-1 text-sm">
              {slices.map((s) => (
                <li key={s.key} className="flex items-center gap-3 border-b py-2 last:border-0">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                  {split === "by_account" && s.key !== "rest"
                    ? <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onAccount(s.key)}>{s.label}</button>
                    : <span className="min-w-0 flex-1 truncate">{s.label}</span>}
                  <span className="text-muted">{percent(s.share)}</span>
                  <span className="w-24 text-right font-medium">{money0(s.value)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead title="Income" sub="Dividends and interest" action={<Link href="/investments?tab=cash-flows" className="text-[13px] font-medium text-accent hover:underline">All</Link>} />
          {p.recent_income.length === 0 ? <p className="text-sm text-muted">No dividends or interest recorded yet.</p> : (
            <ul>
              {p.recent_income.map((f) => (
                <li key={f.flow_key} className="flex justify-between gap-3 border-t py-2 text-sm">
                  <span className="min-w-0 truncate">{f.flow_date ? formatShort(f.flow_date) : "–"} · {f.asset || titleCase(f.flow_type ?? "Income")}<span className="text-muted"> · {f.account_name}</span></span>
                  <span className="font-medium text-good">{signed(f.amount ?? 0)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHead title="Recent activity" action={<Link href="/investments?tab=trades" className="text-[13px] font-medium text-accent hover:underline">All trades</Link>} />
          {p.recent_trades.length === 0 ? <p className="text-sm text-muted">No trades recorded yet.</p> : (
            <ul>
              {p.recent_trades.map((t) => (
                <li key={t.trade_key} className="flex items-center justify-between gap-3 border-t py-2 text-sm">
                  <span className="min-w-0 truncate"><Badge tone={/^buy/i.test(t.side ?? "") ? "accent" : "good"}>{titleCase(t.side ?? "Trade")}</Badge> {t.asset}<span className="text-muted"> · {t.trade_date ? formatShort(t.trade_date) : ""}</span></span>
                  <span className="font-medium">{t.notional_usd === null ? "–" : money(Math.abs(t.notional_usd))}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function AccountRow({ account: a, active, onPick }: { account: AccountCoverage; active: boolean; onPick: () => void }) {
  const note = a.coverage === "balance_only" ? "Balance only"
    : a.coverage === "partial" ? `${money0(a.unallocated)} unallocated`
    : a.coverage === "empty" ? "No balance"
    : `${a.positions} positions`;
  return (
    <li className="border-t">
      <button type="button" onClick={onPick} className={cn("-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-raised/60", active && "bg-raised/60")}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{a.name}</span>
          <span className="block truncate text-[13px] text-muted">{[a.institution, note].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="text-right">
          <span className="block text-sm font-medium">{money(a.balance)}</span>
          {a.coverage === "partial" && <span className="block text-[13px] text-muted">{money0(a.holdings_value)} held</span>}
        </span>
      </button>
    </li>
  );
}

type Row = Holding & { accounts?: string };

function Holdings({ account, onAccount }: { account: string; onAccount: (id: string) => void }) {
  const { data, error, mutate } = useApi<{ items: Holding[] }>(`/holdings${qs({ account_id: account || undefined })}`);
  const [sort, setSort] = useState<{ key: keyof Row; desc: boolean }>({ key: "value", desc: true });
  const [grouped, setGrouped] = useStored<"asset" | "account">("holdings-group", "asset");
  const items = useMemo(() => {
    const rows = data?.items ?? [];
    const list: Row[] = grouped === "account" || account ? rows : consolidate(rows);
    return [...list].sort((a, b) => {
      const [x, y] = [a[sort.key], b[sort.key]];
      if (x === null || y === null || x === undefined || y === undefined) return x === y ? 0 : x == null ? 1 : -1;
      return (typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y))) * (sort.desc ? -1 : 1);
    });
  }, [data, grouped, account, sort]);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const value = items.reduce((s, h) => s + h.value, 0);
  const columns: { key: keyof Row; label: string; left?: boolean; hide?: string }[] = [
    { key: "asset", label: "Asset", left: true },
    { key: "account_name", label: grouped === "asset" && !account ? "Accounts" : "Account", left: true, hide: "hidden md:table-cell" },
    { key: "quantity", label: "Quantity", hide: "hidden sm:table-cell" }, { key: "price", label: "Price", hide: "hidden sm:table-cell" },
    { key: "value", label: "Value" }, { key: "cost_basis", label: "Cost basis", hide: "hidden lg:table-cell" }, { key: "gain", label: "Gain" },
    { key: "portfolio_weight", label: "% of portfolio", hide: "hidden md:table-cell" },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <AccountSelect label="Account" none="All accounts" kinds={INVESTED} value={account} onChange={onAccount} className="w-56 bg-surface" />
          {!account && <Segmented label="Group holdings" value={grouped} onChange={setGrouped} options={[{ value: "asset", label: "Combined" }, { value: "account", label: "By account" }]} />}
        </div>
        <p className="text-sm text-muted">{money(value)} in {items.length} {grouped === "asset" && !account ? "holdings" : "positions"}</p>
      </div>
      {items.length === 0 ? <Card><Empty title="No positions">{account ? "This account has a balance and no holdings loaded." : "Push a positions snapshot to see holdings here."}</Empty></Card> : (
        <TableCard label="Holdings">
          <thead className="border-b"><tr>
            {columns.map((c) => (
              <th key={c.key} className={cn(th, !c.left && "text-right", c.hide)} aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : undefined}>
                <button type="button" className={cn("inline-flex items-center gap-1 hover:text-text", sort.key === c.key && "text-text")} onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : !c.left })}>
                  {c.label}{sort.key === c.key && (sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />)}
                </button>
              </th>
            ))}
          </tr></thead>
          <tbody>
            {items.map((h) => (
              <tr key={`${h.account_id}|${h.asset}|${h.account_name}`} className="border-b last:border-0 hover:bg-raised/40">
                <td className={cn(td, "max-w-30 sm:max-w-64")}><Link href={`/investments?tab=performance&symbol=${encodeURIComponent(h.asset)}`} className="font-medium hover:underline">{h.asset}</Link><span className="block truncate text-[13px] text-muted">{h.asset_name}{h.sector ? ` · ${h.sector}` : ""}</span></td>
                <td className={cn(td, "hidden max-w-48 truncate text-muted md:table-cell")}>{h.account_name}</td>
                <td className={cn(td, "hidden text-right sm:table-cell")}>{quantity(h.quantity)}</td>
                <td className={cn(td, "hidden text-right sm:table-cell")}>{h.price === null ? "\u2013" : price(h.price)}</td>
                <td className={cn(td, "text-right font-medium")}>{money(h.value)}</td>
                <td className={cn(td, "hidden text-right lg:table-cell")}>{h.cost_basis === null ? "\u2013" : money(h.cost_basis)}</td>
                <td className={cn(td, "text-right", gainTone(h.gain))}>{h.gain === null ? "\u2013" : signed(h.gain)}<span className="block text-[13px]">{h.gain_pct !== null && signedPercent(h.gain_pct)}</span></td>
                <td className={cn(td, "hidden text-right text-muted md:table-cell")}>{percent(h.portfolio_weight)}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
    </>
  );
}

function consolidate(rows: Holding[]): Row[] {
  const by = new Map<string, Row>();
  for (const h of rows) {
    const prev = by.get(h.asset);
    if (!prev) {
      by.set(h.asset, { ...h, account_id: null, account_name: h.account_name });
      continue;
    }
    const quantitySum = (prev.quantity ?? 0) + (h.quantity ?? 0);
    const value = prev.value + h.value;
    const cost = prev.cost_basis == null && h.cost_basis == null ? null : (prev.cost_basis ?? 0) + (h.cost_basis ?? 0);
    by.set(h.asset, {
      ...prev,
      quantity: quantitySum,
      value,
      cost_basis: cost,
      gain: cost == null ? null : value - cost,
      gain_pct: cost ? (value - cost) / cost : null,
      price: quantitySum ? value / quantitySum : prev.price,
      portfolio_weight: prev.portfolio_weight + h.portfolio_weight,
      account_name: prev.account_name === h.account_name ? prev.account_name : `${prev.account_name}, ${h.account_name}`,
    });
  }
  return [...by.values()];
}

const sideTone = (side: string | null) => (/^buy/i.test(side ?? "") ? "accent" : /^sell/i.test(side ?? "") ? "good" : "plain") as "accent" | "good" | "plain";

function Trades({ account, onAccount }: { account: string; onAccount: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const [sweeps, setSweeps] = useState(false);
  const [limit, setLimit] = useState(100);
  type Result = { items: Trade[]; total: number; bought: number; sold: number; fees: number; cash_sweeps: number };
  const { data, error, mutate } = useApi<Result>(`/trades${qs({ search, account_id: account, include_cash_sweeps: sweeps, limit })}`);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Input type="search" aria-label="Search trades" placeholder="Search trades" value={search} onChange={(e) => setSearch(e.target.value)} className="w-full bg-surface sm:w-52" />
        <AccountSelect label="Account" none="All accounts" kinds={INVESTED} value={account} onChange={onAccount} className="w-56 bg-surface" />
        <div className="sm:ml-auto"><Switch label={`Show cash sweeps${data ? ` (${data.cash_sweeps})` : ""}`} checked={sweeps} onChange={setSweeps} /></div>
      </div>
      {!data ? <Loading error={error} retry={() => mutate()} /> : (
        <>
          <p className="mb-3 text-sm text-muted">{data.total.toLocaleString()} trades: {money0(data.bought)} bought, {money0(data.sold)} sold, {money(data.fees)} in fees</p>
          {data.items.length === 0 ? <Card><Empty title="No trades match">Trades arrive through the sync API.</Empty></Card> : (
            <TableCard label="Trades">
              <thead className="border-b"><tr>
                <th className={th}>Date</th><th className={th}>Side</th><th className={th}>Asset</th><th className={cn(th, "text-right")}>Quantity</th>
                <th className={cn(th, "text-right")}>Price</th><th className={cn(th, "text-right")}>Total</th><th className={cn(th, "text-right")}>Fee</th><th className={th}>Account</th><th className={th}>Source</th>
              </tr></thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.trade_key} className="border-b last:border-0 hover:bg-raised/40">
                    <td className={cn(td, "text-muted")}>{t.trade_date ? formatFull(t.trade_date) : "\u2013"}</td>
                    <td className={td}><Badge tone={sideTone(t.side)}>{titleCase(t.side ?? "Other")}</Badge>{t.is_cash_sweep && <Badge className="ml-1.5">Sweep</Badge>}</td>
                    <td className={cn(td, "max-w-56 truncate")} title={t.asset_name ?? undefined}><span className="font-medium">{t.asset}</span> <span className="text-muted">{t.asset_name}</span></td>
                    <td className={cn(td, "text-right")}>{quantity(t.quantity)}</td>
                    <td className={cn(td, "text-right")}>{t.price === null ? "\u2013" : price(t.price)}</td>
                    <td className={cn(td, "text-right font-medium")}>{t.notional_usd === null ? "\u2013" : money(Math.abs(t.notional_usd))}</td>
                    <td className={cn(td, "text-right text-muted")}>{t.fee ? quantity(t.fee) + (t.fee_asset && t.fee_asset !== "USD" ? ` ${t.fee_asset}` : "") : "\u2013"}</td>
                    <td className={cn(td, "text-muted")}>{t.account_name}</td>
                    <td className={cn(td, "text-muted")}>{t.source}</td>
                  </tr>
                ))}
              </tbody>
            </TableCard>
          )}
          {data.items.length < data.total && <div className="mt-4 text-center"><Button onClick={() => setLimit(Math.min(2000, limit + 200))}>Load more</Button></div>}
        </>
      )}
    </>
  );
}

function CashFlows({ account, onAccount }: { account: string; onAccount: (id: string) => void }) {
  const [type, setType] = useState("");
  const [limit, setLimit] = useState(100);
  type Result = { items: CashFlow[]; total: number; by_type: { flow_type: string; amount: number; count: number }[] };
  const { data, error, mutate } = useApi<Result>(`/cash-flows${qs({ flow_type: type, account_id: account, limit })}`);
  const { data: every } = useApi<Result>(`/cash-flows${qs({ account_id: account, limit: 1 })}`);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-3">
        <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} className="w-44 bg-surface">
          <option value="">All types</option>
          {every?.by_type.map((t) => <option key={t.flow_type} value={t.flow_type}>{titleCase(t.flow_type)}</option>)}
        </Select>
        <AccountSelect label="Account" none="All accounts" value={account} onChange={onAccount} className="w-56 bg-surface" />
      </div>
      {!data ? <Loading error={error} retry={() => mutate()} /> : data.items.length === 0 ? <Card><Empty title="No cash flows">Deposits, withdrawals, dividends and fees arrive through the sync API.</Empty></Card> : (
        <>
          <Card className="mb-4"><dl className="flex flex-wrap gap-x-10 gap-y-4">{data.by_type.map((t) => <Stat key={t.flow_type} label={`${titleCase(t.flow_type)} (${t.count})`} value={signed0(t.amount)} />)}</dl></Card>
          <TableCard label="Cash flows">
            <thead className="border-b"><tr><th className={th}>Date</th><th className={th}>Type</th><th className={cn(th, "text-right")}>Amount</th><th className={th}>Asset</th><th className={th}>Account</th><th className={th}>Notes</th></tr></thead>
            <tbody>
              {data.items.map((f) => (
                <tr key={f.flow_key} className="border-b last:border-0 hover:bg-raised/40">
                  <td className={cn(td, "text-muted")}>{f.flow_date ? formatFull(f.flow_date) : "\u2013"}</td>
                  <td className={td}>{titleCase(f.flow_type ?? "Other")}</td>
                  <td className={cn(td, "text-right font-medium", (f.amount ?? 0) > 0 && "text-good")}>
                    {f.amount === null ? "\u2013" : !f.currency || f.currency === "USD" ? signed(f.amount) : `${quantity(f.amount)} ${f.currency}`}
                  </td>
                  <td className={td}>{f.asset}</td><td className={cn(td, "text-muted")}>{f.account_name}</td>
                  <td className={cn(td, "max-w-72 truncate text-muted")} title={f.notes ?? undefined}>{f.notes}</td>
                </tr>
              ))}
            </tbody>
          </TableCard>
          {data.items.length < data.total && <div className="mt-4 text-center"><Button onClick={() => setLimit(Math.min(2000, limit + 200))}>Load more</Button></div>}
        </>
      )}
    </>
  );
}
