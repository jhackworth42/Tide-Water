"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { AreaChart, PALETTE, StackBar } from "@/components/charts";
import { FlightDeck, LAYOUT_KEY, readOverviewLayout, type OverviewLayout } from "@/components/flight-deck";
import { CategoryIcon } from "@/components/icons";
import { PaceSummary } from "@/components/pace";
import { TransactionModal, TransactionRow } from "@/components/transaction";
import { Badge, Card, CardHead, cn, Empty, Loading, PageHead, Segmented, Stat } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { formatFull, formatMonth, formatShort, formatWeekday, RANGES, type Range } from "@/lib/dates";
import { money, money0, percent, signed0, signedPercent } from "@/lib/format";
import { useStored } from "@/lib/hooks";
import { KIND_COLOR, KIND_LABEL } from "@/lib/kinds";
import type { getOverview } from "@/server/overview";

type Overview = Awaited<ReturnType<typeof getOverview>>;

const More = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-accent hover:underline">
    {children} <ArrowRight className="size-3.5" />
  </Link>
);

export default function OverviewPage() {
  const [range, setRange] = useStored<Range>("range", "6M");
  const [layout, setLayout] = useStored<OverviewLayout>(LAYOUT_KEY, "flight", readOverviewLayout);
  const { data, error, mutate } = useApi<Overview>(`/overview?range=${range}`);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const { budget, cash_flow, upcoming, review, investments, credits } = data;
  return (
    <>
      <PageHead title="Overview" sub={formatWeekday(data.as_of)}>
        <Segmented<OverviewLayout> label="Overview layout" value={layout} onChange={setLayout} options={[{ value: "classic", label: "Classic" }, { value: "flight", label: "Flight Deck" }]} />
      </PageHead>
      {layout === "flight" ? <FlightDeck data={data} range={range} onRange={setRange} /> : <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-6">
        <SpendingCard data={data} />
        {data.net_worth.groups.length === 0 ? <StartCard /> : <NetWorthCard data={data.net_worth} range={range} onRange={setRange} />}
        <BudgetCard budget={budget} free={data.free_to_spend} />
        <Card className="lg:col-span-3">
          <CardHead title="Net this month" sub={`${formatMonth(data.as_of)} so far`} action={<More href="/cash-flow">Details</More>} />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Stat label="Income" value={money0(cash_flow.income)} tone="good" />
            <Stat label="Spending" value={money0(cash_flow.spending)} />
            <Stat label="Net savings" value={signed0(cash_flow.net)} tone={cash_flow.net < 0 ? "bad" : undefined} />
            <Stat label="Savings rate" value={percent(cash_flow.savings_rate, 0)} tone={(cash_flow.savings_rate ?? 0) < 0 ? "bad" : undefined} />
          </dl>
          <p className="mt-4 text-sm text-muted">
            Last month by this day: {money0(data.previous_cash_flow.spending)} spent, {signed0(data.previous_cash_flow.net)} net.
            {cash_flow.excluded_spending > 0 && ` ${money0(cash_flow.excluded_spending)} excluded.`}
          </p>
          <div className="mt-5 space-y-2.5 text-[13px] text-muted" aria-hidden>
            {([["Income", cash_flow.income, "var(--good)"], ["Spending", cash_flow.spending, "var(--accent)"]] as const).map(([label, v, color]) => (
              <div key={label} className="flex items-center gap-3">
                <span className="w-14">{label}</span>
                <div className="h-3 flex-1 rounded-full bg-raised">
                  <div className="h-full rounded-full" style={{ background: color, width: `${(Math.max(0, v) / Math.max(cash_flow.income, cash_flow.spending, 1)) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="overflow-hidden p-0 sm:p-0 lg:col-span-4">
          <div className="p-4 pb-0 sm:p-5 sm:pb-0">
            <CardHead
              title="Needs review"
              sub={review.total > 0 ? `${review.total} new ${review.total === 1 ? "transaction" : "transactions"} to check` : undefined}
              action={review.total > 0 && (
                <span className="flex items-center gap-4">
                  <button type="button" className="text-[13px] font-medium text-muted hover:text-text" onClick={() =>
                    send("POST", "/transactions/bulk", { transaction_ids: review.items.map((t) => t.transaction_id), changes: { reviewed: true } }, "Marked reviewed")}>
                    Mark these reviewed
                  </button>
                  <More href="/transactions?reviewed=false">All</More>
                </span>
              )}
            />
          </div>
          {review.total === 0 ? <Empty title="You're all caught up">New transactions will show up here to check.</Empty> : (
            <ul>{review.items.map((t) => <TransactionRow key={t.transaction_id} t={t} onOpen={setOpen} />)}</ul>
          )}
        </Card>

        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card>
            <CardHead title="Coming up" action={<More href="/recurring">All</More>} />
            {upcoming.length === 0 ? <p className="text-sm text-muted">Nothing due in the next three weeks.</p> : (
              <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                {upcoming.map((u) => (
                  <li key={`${u.recurring_id}${u.date}`} className="w-36 shrink-0 rounded-xl border px-3 py-2 text-sm">
                    <CategoryIcon icon={u.icon} color={u.color} size="sm" />
                    <span className="mt-2 block truncate font-medium">{u.name}</span>
                    <span className="block text-[13px] text-muted">{formatShort(u.date)}</span>
                    <span className="font-medium">{money(u.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {credits.length > 0 && (
            <Card>
              <CardHead title="Credits to use" action={<More href="/cards">All</More>} />
              <ul className="space-y-3">
                {credits.map((c) => (
                  <li key={c.credit_id} className="flex items-center gap-3 text-sm">
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <Badge tone={c.days_left <= 14 ? "bad" : c.days_left <= 45 ? "warn" : "plain"}>{c.days_left === 0 ? "Today" : `${c.days_left} days`}</Badge>
                    <span className="font-medium">{money(c.remaining)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <Card className="lg:col-span-6">
          <CardHead title="Investments" action={<More href="/investments">Details</More>} />
          <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
            <Stat label="Value" value={money0(investments.total_value)} />
            <Stat label="Unrealized gain" value={signed0(investments.unrealized_gain)} hint={signedPercent(investments.unrealized_gain_pct)} tone={investments.unrealized_gain < 0 ? "bad" : "good"} />
            <Stat label="Last 30 days" value={signed0(investments.change_30d)} hint={signedPercent(investments.change_30d_pct)} tone={investments.change_30d < 0 ? "bad" : "good"} />
          </div>
          <Legend slices={investments.allocation.map((a, i) => ({ ...a, color: PALETTE[i % PALETTE.length] }))} />
        </Card>
      </div>
      <TransactionModal id={open} onClose={() => setOpen(null)} />
      </>}
    </>
  );
}

function Legend({ slices }: { slices: { key: string; label: string; value: number; share: number; color: string }[] }) {
  if (slices.length === 0) return null;
  return (
    <>
      <StackBar className="mt-5" slices={slices} describe="Allocation by asset class" />
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
        {slices.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: s.color }} />
            {s.label} <span className="text-muted">{percent(s.share, 0)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Takes the chart's place while the ledger has no accounts. */
function StartCard() {
  const ways = [
    ["/accounts", "Add an account", "Enter a balance by hand."],
    ["/settings?tab=data", "Import a CSV", "From your bank, Copilot Money or the DuckDB ledger."],
    ["/settings?tab=api", "Connect a script or assistant", "Push data through the API, or connect over MCP."],
  ];
  return (
    <Card className="lg:col-span-6">
      <CardHead title="Add your accounts" sub="Net worth and spending fill in as data arrives." />
      <ul className="-mb-2">
        {ways.map(([href, title, about]) => (
          <li key={href} className="border-t">
            <Link href={href} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-3 text-sm hover:bg-raised/60">
              <span className="min-w-0 flex-1"><span className="block font-medium">{title}</span> <span className="text-muted">{about}</span></span>
              <ArrowRight className="size-4 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function NetWorthCard({ data, range, onRange }: { data: Overview["net_worth"]; range: Range; onRange: (r: Range) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const first = data.points[0];
  const point = at === null ? null : data.points[Math.min(at, data.points.length - 1)];
  const value = point?.net ?? data.net_worth;
  const change = value - first.net;
  const assets = data.groups.filter((g) => !g.liability);
  const debts = data.groups.filter((g) => g.liability);
  return (
    <Card className="lg:col-span-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Net worth{point && ` on ${formatFull(point.date)}`}</p>
          <p className="mt-0.5 text-4xl font-semibold tracking-tight" data-testid="net-worth">{money0(value)}</p>
          <p className={cn("mt-1 text-sm font-medium", change < 0 ? "text-bad" : "text-good")}>
            {signed0(change)} ({signedPercent(first.net ? change / Math.abs(first.net) : null)})
            <span className="font-normal text-muted"> since {formatShort(first.date)}</span>
          </p>
        </div>
        <Segmented label="Range" value={range} onChange={onRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
      </div>
      <div className="mt-4">
        <AreaChart
          points={data.points.map((p) => ({ label: formatShort(p.date), value: p.net }))}
          onHover={setAt}
          describe={`Net worth from ${money0(first.net)} to ${money0(data.net_worth)}. Use the arrow keys to read each day.`}
        />
      </div>
      <div className="mt-5 grid gap-5 border-t pt-5 sm:grid-cols-2">
        {[{ title: "Assets", total: point?.assets ?? data.assets, groups: assets }, { title: "Liabilities", total: point?.liabilities ?? data.liabilities, groups: debts }].map((side) => (
          <div key={side.title}>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-sm text-muted">{side.title}</h2>
              <span className="text-lg font-semibold">{money0(side.total)}</span>
            </div>
            <StackBar describe={`${side.title} by group`} slices={side.groups.map((g) => ({ key: g.kind, label: KIND_LABEL[g.kind], value: g.total, color: KIND_COLOR[g.kind] }))} />
            <ul className="mt-3 space-y-1.5 text-sm">
              {side.groups.map((g) => (
                <li key={g.kind}>
                  <Link href={`/accounts#${g.kind}`} className="flex items-center gap-2 hover:underline">
                    <span className="size-2.5 rounded-full" style={{ background: KIND_COLOR[g.kind] }} />
                    {KIND_LABEL[g.kind]}
                    <span className="ml-auto font-medium">{money0(g.total)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

function SpendingCard({ data }: { data: Overview }) {
  const pace = data.spending;
  const free = data.free_to_spend;
  return (
    <Card className="lg:col-span-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Free to spend</p>
          <p className="mt-0.5 text-4xl font-semibold tracking-tight">{free === null ? "No budget yet" : money0(free)}</p>
          <p className="mt-1 text-sm text-muted">{money0(pace.spent)} spent this month, not counting recurring charges</p>
        </div>
        <More href="/budgets">Budgets</More>
      </div>
      <div className="mt-4">
        <AreaChart
          points={pace.points.map((p) => ({ label: formatShort(p.date), value: p.spent }))}
          guide={pace.target > 0 ? pace.guide.map((p) => ({ label: formatShort(p.date), value: p.spent })) : undefined}
          describe="Spending so far this month, with an even pace as a dotted line"
        />
      </div>
    </Card>
  );
}

function BudgetCard({ budget, free }: { budget: Overview["budget"]; free: number | null }) {
  return (
    <Card className="lg:col-span-3">
      <CardHead title="Budget" sub={formatMonth(`${budget.month}-01`)} action={<More href="/budgets">Details</More>} />
      {budget.total_budget === 0 && budget.budgeted.length === 0 ? (
        <Empty title="No budget yet" action={<Link href="/budgets" className="text-sm font-medium text-accent hover:underline">Set one up</Link>}>Give your main categories a monthly amount to see your pace.</Empty>
      ) : (
        <>
          {free !== null && <p className="mb-3 text-sm text-muted">{money0(free)} free to spend</p>}
          <PaceSummary budget={budget} />
          {budget.budgeted.length > 0 && (
            <ul className="mt-4 space-y-2 border-t pt-4 text-sm">
              {budget.budgeted.map((l) => (
                <li key={l.category_id} className="flex items-center gap-3">
                  <CategoryIcon icon={l.icon} color={l.color} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className={l.remaining < 0 ? "text-bad" : "text-muted"}>{money0(Math.abs(l.remaining))} {l.remaining < 0 ? "over" : "left"}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
