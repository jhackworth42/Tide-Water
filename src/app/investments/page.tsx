"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AreaChart, Donut, PALETTE } from "@/components/charts";
import { ByAssetView, EmptyHoldings } from "@/components/by-asset";
import { TaxHarvestCard } from "@/components/tax-harvest";
import { WalletStrip } from "@/components/wallets";
import { cn, Loading, PageHead, Segmented } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { INVEST_PERIODS, type InvestPeriod } from "@/lib/invest-period";
import { money, money0, percent, quantity, signed, signed0, signedPercent } from "@/lib/format";
import { useQuery, useStored } from "@/lib/hooks";
import type { getPortfolio, Holding } from "@/server/investments";
import type { getPeriodPnl, openLots } from "@/server/period-pnl";

const gainTone = (n: number | null | undefined) => (n == null || n === 0 ? "text-muted" : n < 0 ? "text-bad" : "text-good");

export default function InvestmentsPage() {
  const [params, setQuery] = useQuery();
  if (params.get("tab") === "trades") return <Trades onBack={() => setQuery({ tab: null })} />;
  return <Portfolio />;
}

function Portfolio() {
  const [period, setPeriod] = useStored<InvestPeriod>("invest-period", "1M");
  const [split, setSplit] = useState<"by_sector" | "by_class" | "by_account">("by_sector");
  const [view, setView] = useStored<"account" | "asset">("invest-asset-view", "account");
  const { data: p, error, mutate } = useApi<Awaited<ReturnType<typeof getPortfolio>>>(`/investments?range=6M`);
  const { data: pnl } = useApi<Awaited<ReturnType<typeof getPeriodPnl>>>(`/investments/period${qs({ period })}`);
  if (!p) return <Loading error={error} retry={() => mutate()} />;
  const slices = (p.allocation[split] ?? []).slice(0, 8).map((s, i) => ({ ...s, color: PALETTE[i % PALETTE.length] }));
  const drivers = (pnl?.drivers ?? []).slice(0, 8);
  const max = Math.max(1, ...drivers.map((d) => Math.abs(d.amount)));
  const chart = (pnl?.points?.length ? pnl.points : p.points).map((x) => ({ label: formatShort(x.date), value: x.value }));
  return (
    <>
      <PageHead title="Investments">
        <Link href="/investments?tab=trades" className="text-[13px] text-muted hover:text-text">Trades</Link>
      </PageHead>
      <WalletStrip />
      <TaxHarvestCard />
      <section className="rounded-2xl border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted">Portfolio</p>
            <p className="text-4xl font-semibold tracking-tight">{money0(p.total_value)}</p>
            <p className={cn("mt-1 text-sm font-medium", gainTone(pnl?.amount))}>
              {pnl?.amount == null ? "P&L unavailable" : signed0(pnl.amount)}
              {pnl?.pct != null && <span> {signedPercent(pnl.pct)}</span>}
              {pnl && pnl.quality !== "prices" && pnl.quality !== "cost" && <span className="font-normal text-muted"> · {pnl.quality === "missing" ? "missing" : "approximate"}</span>}
            </p>
          </div>
          <Segmented label="Period" value={period} onChange={setPeriod} className="scroll-quiet max-w-full overflow-x-auto" options={INVEST_PERIODS.map((value) => ({ value, label: value === "ALL" ? "All" : value }))} />
        </div>
        {chart.length > 1 && <div className="mt-3"><AreaChart height={200} points={chart} describe="Portfolio value" /></div>}
      </section>

      <section className="mt-4 rounded-2xl border bg-surface p-4 sm:p-5">
        <h2 className="text-sm font-semibold">Top drivers</h2>
        {drivers.length === 0 ? <p className="mt-2 text-sm text-muted">No P&L for this period</p> : (
          <ul className="mt-2">
            {drivers.map((d) => (
              <li key={d.asset} className="grid grid-cols-[4.5rem_minmax(0,1fr)_5.5rem] items-center gap-2 py-1.5 text-sm">
                <span className="truncate font-medium">{d.asset}</span>
                <span className="relative h-2 rounded-full bg-raised">
                  <span className="absolute top-0 h-2 rounded-full" style={{
                    width: `${Math.abs(d.amount) / max * 50}%`,
                    left: d.amount >= 0 ? "50%" : undefined,
                    right: d.amount < 0 ? "50%" : undefined,
                    background: d.amount >= 0 ? "var(--good)" : "var(--bad)",
                  }} />
                </span>
                <span className={cn("text-right", gainTone(d.amount))}>{signed0(d.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-4 rounded-2xl border bg-surface p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Allocation</h2>
          <Segmented label="Allocation" value={split} onChange={setSplit} options={[
            { value: "by_sector", label: "Sector" }, { value: "by_class", label: "Class" }, { value: "by_account", label: "Account" },
          ]} />
        </div>
        <div className="flex flex-col items-center gap-4 sm:flex-row">
          <Donut slices={slices} size={148} describe="Allocation"><span className="text-sm font-semibold">{money0(p.total_value)}</span></Donut>
          <ul className="w-full min-w-0 flex-1 text-sm">
            {slices.map((s) => (
              <li key={s.key} className="flex items-center gap-2 py-1">
                <span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <span className="text-muted">{percent(s.share, 0)}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="mt-4">
        <Segmented label="Holdings view" value={view} onChange={setView} options={[{ value: "account", label: "By account" }, { value: "asset", label: "By asset" }]} />
      </div>
      {view === "asset" ? <div className="mt-3"><ByAssetView /></div> : <Holdings rows={p.holdings} accounts={p.accounts} />}

      <section className="mt-4 rounded-2xl border bg-surface p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold">Income</h2>
          <span className="text-sm text-muted">{money0(p.income_ytd)} this year</span>
        </div>
        <ul className="mt-2">
          {p.recent_income.length === 0 && <li className="text-sm text-muted">None yet</li>}
          {p.recent_income.map((f) => (
            <li key={f.flow_key} className="flex justify-between gap-3 py-1 text-sm">
              <span className="min-w-0 truncate">{f.asset || "Income"}<span className="text-muted"> · {f.flow_date ? formatShort(f.flow_date) : ""}</span></span>
              <span className="text-good">{signed(f.amount ?? 0)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Holdings({ rows, accounts }: { rows: Holding[]; accounts: { account_id: string; name: string; institution: string | null; coverage: string; gap_note: string | null; balance: number }[] }) {
  const missing = accounts.filter((a) => a.coverage === "balance_only" || a.coverage === "partial");
  const [open, setOpen] = useState<string | null>(null);
  const list = [...rows].sort((a, b) => b.value - a.value);
  return (
    <section className="mt-4 overflow-hidden rounded-2xl border bg-surface">
      <h2 className="px-4 pt-4 text-sm font-semibold">Holdings</h2>
      {missing.map((account) => (
        <div key={account.account_id} className="border-t pt-2">
          <p className="px-4 text-sm font-medium">{account.name} · {money(account.balance)}</p>
          {account.coverage === "balance_only"
            ? <EmptyHoldings account={{ ...account, kind: "investment" }} coverage={account as never} />
            : <p className="px-4 pb-2 text-[13px] text-muted">{account.gap_note}</p>}
        </div>
      ))}
      <ul className="mt-2">
        {list.map((h) => {
          const key = `${h.account_id}|${h.asset}`;
          return (
            <li key={key} className="border-t">
              <button type="button" className="flex w-full items-center gap-3 px-4 py-2.5 text-left" onClick={() => setOpen(open === key ? null : key)} aria-expanded={open === key}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{h.asset}</span>
                  <span className="block truncate text-[13px] text-muted">{h.account_name}</span>
                </span>
                <span className="text-right text-sm">
                  <span className="block font-medium">{money(h.value)}</span>
                  <span className={cn("block text-[13px]", gainTone(h.gain))}>{h.gain == null ? "–" : signed(h.gain)}</span>
                </span>
                <ChevronDown className={cn("size-4 text-muted", open === key && "rotate-180")} />
              </button>
              {open === key && <Lots asset={h.asset} accountId={h.account_id} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Lots({ asset, accountId }: { asset: string; accountId: string | null }) {
  const { data } = useApi<Awaited<ReturnType<typeof openLots>>>(`/investments/open-lots${qs({ asset, account_id: accountId ?? undefined })}`);
  if (!data) return <p className="px-4 pb-3 text-sm text-muted">Loading…</p>;
  if (!data.covered) return <p className="px-4 pb-3 text-sm text-muted">No lots</p>;
  const losses = data.items.filter((lot) => (lot.gain ?? 0) < 0);
  const gains = data.items.filter((lot) => (lot.gain ?? 0) >= 0);
  return (
    <div className="px-4 pb-3 text-sm">
      {data.summary && <p className="pb-2 text-[13px] text-muted">{data.summary}</p>}
      {[losses, gains].map((group, index) => group.length > 0 && (
        <ul key={index}>
          {group.map((lot, i) => (
            <li key={`${lot.date}-${lot.label}-${i}`} className="flex justify-between gap-3 py-1 text-muted">
              <span>
                {lot.label ?? (lot.date ? formatShort(lot.date) : "–")} · {quantity(lot.quantity)}
                {lot.estimated ? " · estimated" : ""}
                {lot.average != null ? ` · ${money(lot.average)}` : ""}
              </span>
              <span className={gainTone(lot.gain)}>{lot.basis_unknown ? "basis unknown" : lot.gain == null ? money(lot.cost_basis) : signed(lot.gain)}</span>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

function Trades({ onBack }: { onBack: () => void }) {
  const { data } = useApi<{ items: { trade_key: string; trade_date: string | null; asset: string | null; side: string | null; notional_usd: number | null }[] }>("/trades?limit=40");
  return (
    <>
      <PageHead title="Trades"><button type="button" onClick={onBack} className="text-[13px] text-muted">Back</button></PageHead>
      {!data ? <Loading /> : (
        <ul className="overflow-hidden rounded-2xl border bg-surface">
          {data.items.map((t) => (
            <li key={t.trade_key} className="flex justify-between gap-3 border-b px-4 py-2 text-sm last:border-0">
              <span className="min-w-0 truncate">{t.asset} <span className="text-muted">{t.side} {t.trade_date ? formatShort(t.trade_date) : ""}</span></span>
              <span>{t.notional_usd == null ? "–" : money(Math.abs(t.notional_usd))}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
