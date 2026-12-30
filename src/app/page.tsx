"use client";

import { ChevronDown, Plus } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AccountModal } from "@/components/account-form";
import { ByAssetView, EmptyHoldings } from "@/components/by-asset";
import { GrokSavingsCard } from "@/components/grok-savings";
import { StaleBadge } from "@/components/stale-badge";
import { AreaChart, PALETTE, StackBar } from "@/components/charts";
import { TransactionModal, TransactionRow } from "@/components/transaction";
import { UpcomingPayments } from "@/components/upcoming-payments";
import { Button, cn, Loading, PageHead, Segmented } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { formatShort, RANGES, type Range } from "@/lib/dates";
import { money, money0, percent, quantity, signed, signed0, signedPercent } from "@/lib/format";
import { HOME_GROUP_LABEL, HOME_GROUP_ORDER, homeGroup, showsHoldings, type HomeGroup } from "@/lib/home-groups";
import { useStored } from "@/lib/hooks";
import type { Account } from "@/server/accounts";
import type { AccountCoverage, Holding } from "@/server/investments";
import type { getNetWorth } from "@/server/networth";
import type { Transaction } from "@/server/transactions";

export default function HomePage() {
  return <Suspense fallback={<Loading />}><Home /></Suspense>;
}

function Home() {
  const params = useSearchParams();
  const [range, setRange] = useStored<Range>("range", "6M");
  const { data: worth, error, mutate } = useApi<Awaited<ReturnType<typeof getNetWorth>>>(`/net-worth?range=${range}`);
  const { data: accounts } = useApi<{ items: Account[] }>("/accounts?include_inactive=true");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(params.get("account"));
  const [txn, setTxn] = useState<string | null>(null);
  const [view, setView] = useStored<"account" | "asset">("home-asset-view", "account");
  const [showEmpty, setShowEmpty] = useState(false);
  if (!worth || !accounts) return <Loading error={error} retry={() => mutate()} />;
  const active = accounts.items.filter((a) => a.active);
  const closed = accounts.items.filter((a) => !a.active);
  const empty = active.filter((a) => a.balance === 0);
  const visible = active.filter((a) => a.balance !== 0 || showEmpty);
  const groups = new Map<HomeGroup, Account[]>();
  for (const account of visible) {
    const group = homeGroup(account);
    groups.set(group, [...(groups.get(group) ?? []), account]);
  }
  const invested = new Set(["investment", "crypto", "retirement"]);
  const first = worth.points[0];
  return (
    <>
      <PageHead title="Home">
        <Button onClick={() => setAdding(true)}><Plus className="size-4" /> Add</Button>
      </PageHead>
      <section className="rounded-2xl border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted">Net worth</p>
            <p className="text-4xl font-semibold tracking-tight" data-testid="net-worth">{money0(worth.net_worth)}</p>
            {first && <p className={cn("mt-1 text-sm", worth.change < 0 ? "text-bad" : "text-good")}>{signed0(worth.change)} <span className="text-muted">{range}</span></p>}
          </div>
          <Segmented label="Range" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
        </div>
        {worth.points.length > 1 && (
          <div className="mt-3">
            <AreaChart height={180} points={worth.points.map((p) => ({ label: formatShort(p.date), value: p.net }))} describe="Net worth" />
          </div>
        )}
      </section>
      <div className="mt-4"><UpcomingPayments /></div>
      <GrokSavingsCard />
      <div className="mt-6 space-y-5">
        <Segmented label="Holdings view" value={view} onChange={setView} options={[{ value: "account", label: "By account" }, { value: "asset", label: "By asset" }]} />
        {view === "asset" && <ByAssetView />}
        {HOME_GROUP_ORDER.filter((g) => groups.has(g) && !(view === "asset" && invested.has(g))).map((group) => {
          const list = groups.get(group)!;
          const total = list.filter((a) => a.include_in_net_worth).reduce((s, a) => s + a.balance, 0);
          return (
            <section key={group}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <h2 className="text-sm font-semibold">{HOME_GROUP_LABEL[group]}</h2>
                <span className="text-sm font-medium">{money(total)}</span>
              </div>
              <ul className="overflow-hidden rounded-2xl border bg-surface">
                {list.map((account) => (
                  <AccountAccordion key={account.account_id} account={account} open={open === account.account_id} onToggle={() => setOpen(open === account.account_id ? null : account.account_id)} onTxn={setTxn} />
                ))}
              </ul>
            </section>
          );
        })}
        {empty.length > 0 && !showEmpty && (
          <button type="button" className="px-1 text-[13px] text-muted" onClick={() => setShowEmpty(true)}>Show empty</button>
        )}
        {closed.length > 0 && (
          <section>
            <h2 className="mb-2 px-1 text-sm font-semibold text-muted">Closed</h2>
            <ul className="overflow-hidden rounded-2xl border bg-surface">
              {closed.map((account) => (
                <AccountAccordion key={account.account_id} account={account} open={open === account.account_id} onToggle={() => setOpen(open === account.account_id ? null : account.account_id)} onTxn={setTxn} />
              ))}
            </ul>
          </section>
        )}
      </div>
      <AccountModal open={adding} onClose={() => setAdding(false)} />
      <TransactionModal id={txn} onClose={() => setTxn(null)} />
    </>
  );
}

function AccountAccordion({ account, open, onToggle, onTxn }: { account: Account; open: boolean; onToggle: () => void; onTxn: (id: string) => void }) {
  return (
    <li className="border-b last:border-0">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raised/50">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{account.name}</span>
          <span className="flex min-w-0 items-center gap-2 text-[13px] text-muted">
            <span className="truncate">{[account.institution, account.last4 && `••${account.last4}`].filter(Boolean).join(" · ")}</span>
            <StaleBadge date={account.balance_date} />
          </span>
        </span>
        <span className="text-sm font-medium">{money(account.balance)}</span>
        <ChevronDown className={cn("size-4 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open && (showsHoldings(account) ? <HoldingList account={account} /> : <TxnList accountId={account.account_id} onTxn={onTxn} />)}
      {open && <div className="px-4 pb-3"><Link href={`/accounts/${encodeURIComponent(account.account_id)}`} className="text-[13px] text-muted hover:text-text">Account details</Link></div>}
    </li>
  );
}

function HoldingList({ account }: { account: Account }) {
  const { data } = useApi<{ items: Holding[]; coverage?: AccountCoverage | null }>(`/holdings${qs({ account_id: account.account_id })}`);
  if (!data) return <p className="px-4 pb-3 text-sm text-muted">Loading…</p>;
  const rows = [...data.items].sort((a, b) => b.value - a.value);
  if (rows.length === 0) return <EmptyHoldings account={account} coverage={data.coverage} />;
  const slices = rows.slice(0, 8).map((h, i) => ({ key: h.asset, label: h.asset, value: h.value, color: PALETTE[i % PALETTE.length] }));
  return (
    <div className="px-4 pb-2">
      <StackBar className="mb-2" slices={slices} describe="Holdings by value" />
      <ul>
        {rows.map((h) => (
          <li key={h.asset} className="border-t py-2 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate font-medium">{h.asset}</span>
              <span className="font-medium">{money(h.value)}</span>
            </div>
            <div className="mt-0.5 flex items-baseline justify-between gap-3 text-[13px] text-muted">
              <span>{quantity(h.quantity)} · {percent(h.weight, 0)}</span>
              <span className={h.gain == null ? "" : h.gain < 0 ? "text-bad" : "text-good"}>{h.gain == null ? "–" : `${signed(h.gain)} ${signedPercent(h.gain_pct)}`}</span>
            </div>
          </li>
        ))}
      </ul>
      {data.coverage?.gap_note && <p className="pb-2 text-[13px] text-muted">{data.coverage.gap_note}</p>}
    </div>
  );
}

function TxnList({ accountId, onTxn }: { accountId: string; onTxn: (id: string) => void }) {
  const { data } = useApi<{ items: Transaction[] }>(`/transactions${qs({ account_id: accountId, limit: 10 })}`);
  if (!data) return <p className="px-4 pb-3 text-sm text-muted">Loading…</p>;
  if (data.items.length === 0) return <p className="px-4 pb-3 text-sm text-muted">No transactions</p>;
  return <ul>{data.items.map((t) => <TransactionRow key={t.transaction_id} t={t} onOpen={onTxn} showDate showAccount={false} />)}</ul>;
}
