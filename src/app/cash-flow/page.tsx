"use client";

import Link from "next/link";
import { useState } from "react";
import { BarChart, Donut } from "@/components/charts";
import { CategoryIcon } from "@/components/icons";
import { Button, Card, CardHead, Empty, Loading, PageHead, Segmented, Skeleton, Stat, Switch } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { addDays, addMonths, formatMonth, formatMonthShort, monthEnd, monthStart } from "@/lib/dates";
import { money, money0, percent, signed0 } from "@/lib/format";
import { useStored, useToday } from "@/lib/hooks";
import type { CategorySpend, MonthFlow } from "@/server/cashflow";

type Spending = {
  total: number; previous_total: number; income: number; net: number; excluded_spending: number;
  categories: CategorySpend[]; merchants: { merchant: string; spent: number; transactions: number }[];
};
type Window = "mtd" | "ytd" | "3m" | "12m" | "4w";

const WINDOWS: { value: Window; label: string }[] = [
  { value: "mtd", label: "Month" }, { value: "ytd", label: "Year" }, { value: "3m", label: "3 mo" },
  { value: "12m", label: "12 mo" }, { value: "4w", label: "4 weeks" },
];

function bounds(window: Window, today: string) {
  if (window === "mtd") return { from: monthStart(today), to: today };
  if (window === "ytd") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (window === "3m") return { from: addMonths(today, -3), to: today };
  if (window === "12m") return { from: addMonths(today, -12), to: today };
  return { from: addDays(today, -27), to: today };
}

export default function CashFlowPage() {
  const today = useToday();
  const [months, setMonths] = useStored<"6" | "12" | "24">("cash-flow-months", "12");
  const [window, setWindow] = useStored<Window>("cash-flow-window", "mtd");
  const [excludedFlag, setExcludedFlag] = useStored<"yes" | "no">("cash-flow-excluded", "no");
  const excluded = excludedFlag === "yes";
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const { data, error, mutate } = useApi<{ months: MonthFlow[] }>(`/analytics/cash-flow${qs({ months, include_excluded: excluded ? "true" : undefined })}`);
  const list = data?.months ?? [];
  const month = list.find((m) => m.month === picked) ?? list[list.length - 1];
  const range = today ? (picked && month ? { from: `${month.month}-01`, to: today.startsWith(month.month) ? today : monthEnd(`${month.month}-01`) } : bounds(window, today)) : null;
  const { data: spending } = useApi<Spending>(range ? `/analytics/spending${qs({ from: range.from, to: range.to, include_excluded: excluded ? "true" : undefined })}` : null);
  if (!data || !today || !range) return <Loading error={error} retry={() => mutate()} />;

  const cats = spending?.categories.filter((c) => c.spent > 0) ?? [];
  const change = spending && spending.previous_total > 0 ? spending.total / spending.previous_total - 1 : null;
  const link = (extra: Record<string, string>) => `/transactions${qs({ from: range.from, to: range.to, ...extra })}`;
  const average = (f: (m: MonthFlow) => number) => list.slice(0, -1).reduce((s, m) => s + f(m), 0) / Math.max(1, list.length - 1);
  const title = picked && month ? `${formatMonth(`${month.month}-01`)}${today.startsWith(month.month) ? " so far" : ""}` : WINDOWS.find((w) => w.value === window)?.label;

  return (
    <>
      <PageHead title="Cash flow" sub={list.length > 1 ? `Averaging ${money0(average((m) => m.income))} in and ${money0(average((m) => m.spending))} out per full month` : undefined}>
        <Segmented label="Months shown" value={months} onChange={setMonths} options={[{ value: "6", label: "6 mo" }, { value: "12", label: "12 mo" }, { value: "24", label: "24 mo" }]} />
      </PageHead>
      <Card>
        <CardHead title="Income and spending" sub="Pick a month to break it down" action={
          <span className="flex gap-4 text-[13px] text-muted">
            <Key color="var(--good)">Income</Key><Key color="var(--accent)">Spending</Key>
          </span>
        } />
        {list.length === 0 ? <Empty title="No cash flow yet">Income and spending show up here once transactions arrive.</Empty> : (
          <BarChart height={240} describe="Income and spending by month" selected={month?.month} onSelect={setPicked} bars={list.map((m) => ({
            key: m.month, label: formatMonthShort(`${m.month}-01`),
            values: [{ name: "Income", value: m.income, color: "var(--good)" }, { name: "Spending", value: m.spending, color: "var(--accent)" }],
          }))} />
        )}
      </Card>
      <div className="mb-3 mt-7 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="Period" value={window} onChange={(v) => { setPicked(null); setWindow(v); }} options={WINDOWS} />
          <Switch label="Include excluded" checked={excluded} onChange={(on) => setExcludedFlag(on ? "yes" : "no")} />
        </div>
      </div>
      <Card>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Income" value={money0(spending?.income ?? 0)} tone="good" />
          <Stat label="Spending" value={money0(spending?.total ?? 0)} />
          <Stat label="Net" value={signed0(spending?.net ?? 0)} tone={(spending?.net ?? 0) < 0 ? "bad" : undefined} />
          <Stat label="Excluded" value={money0(spending?.excluded_spending ?? 0)} />
        </dl>
        {spending && spending.previous_total > 0 && (
          <p className="mt-3 text-sm text-muted">
            {money0(spending.total)} spent, {percent(Math.abs(spending.total / spending.previous_total - 1), 0)} {spending.total > spending.previous_total ? "more" : "less"} than the previous period of the same length.
          </p>
        )}
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHead title="Where it went" sub={change !== null && `${percent(Math.abs(change), 0)} ${change > 0 ? "more" : "less"} than the period before`} />
          {!spending ? <Skeleton className="h-64" /> : cats.length === 0 ? <Empty title="No spending in this period" /> : (
            <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
              <Donut describe="Spending by category" slices={cats.map((c) => ({ key: c.category_id ?? "none", label: `${c.name}: ${money(c.spent)}`, value: c.spent, color: c.color }))}>
                <span className="text-xl font-semibold tracking-tight">{money0(spending.total)}</span>
                <span className="text-[13px] text-muted">spent</span>
              </Donut>
              <ul className="w-full min-w-0 flex-1">
                {(all ? cats : cats.slice(0, 12)).map((c) => (
                  <li key={c.category_id ?? "none"}>
                    <Link href={link({ category_id: c.category_id ?? "none" })} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-raised">
                      <CategoryIcon icon={c.icon} color={c.color} size="sm" />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      <span className="w-10 text-right text-muted">{percent(c.share, 0)}</span>
                      <span className="w-20 text-right font-medium">{money0(c.spent)}</span>
                    </Link>
                  </li>
                ))}
                {cats.length > 12 && <li><Button size="sm" tone="quiet" className="-ml-2 mt-1" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${cats.length - 12} more`}</Button></li>}
              </ul>
            </div>
          )}
        </Card>
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHead title="Savings rate" sub="Share of income kept" />
            {list.length === 0 ? <p className="text-sm text-muted">Nothing to chart yet.</p> : (
              <BarChart height={170} describe="Savings rate by month" format={(n) => percent(n, 0)} selected={month?.month} onSelect={setPicked}
                bars={list.map((m) => ({ key: m.month, label: formatMonthShort(`${m.month}-01`), values: [{ name: "Savings rate", value: m.savings_rate ?? 0, color: (m.savings_rate ?? 0) < 0 ? "var(--bad)" : "var(--good)" }] }))} />
            )}
          </Card>
          <Card>
            <CardHead title="Top merchants" />
            {(spending?.merchants ?? []).length === 0 ? <p className="text-sm text-muted">No merchants in this period.</p> : (
              <ul>
                {(spending?.merchants ?? []).slice(0, 8).map((m) => (
                  <li key={m.merchant}>
                    <Link href={link({ search: m.merchant })} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-raised">
                      <span className="min-w-0 flex-1 truncate">{m.merchant}</span>
                      {m.transactions > 1 && <span className="text-muted">{m.transactions} times</span>}
                      <span className="w-16 text-right font-medium">{money0(m.spent)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

const Key = ({ color, children }: { color: string; children: string }) => (
  <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: color }} />{children}</span>
);
