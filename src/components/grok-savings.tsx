"use client";

import { AreaChart, Donut, PALETTE } from "@/components/charts";
import { Badge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import type { listGrokSavings } from "@/server/grok-savings";

type Savings = Awaited<ReturnType<typeof listGrokSavings>>;

export function GrokSavingsCard() {
  const { data } = useApi<Savings>("/grok-savings");
  if (!data || data.items.length === 0) return null;
  const points = data.points.length === 1
    ? [{ label: formatShort(data.points[0].date), value: 0 }, { label: formatShort(data.points[0].date), value: data.points[0].value }]
    : data.points.map((point) => ({ label: formatShort(point.date), value: point.value }));
  const slices = data.by_type.map((row, i) => ({ key: row.type, label: row.label, value: row.value, color: PALETTE[i % PALETTE.length] }));
  return (
    <section className="mt-4 rounded-2xl border bg-surface p-4">
      <p className="text-sm text-muted">Grok has saved you</p>
      <p className="text-3xl font-semibold tracking-tight" data-testid="grok-saved">{money0(data.headline)}</p>
      <p className="mt-1 text-[13px] text-muted">{money(data.one_time_total)} once · {money(data.annual_run_rate)} a year · {money(data.ytd_value)} this year</p>
      {data.replaced_apps.value > 0 && (
        <div className="mt-3 flex items-baseline justify-between gap-3 rounded-xl bg-raised px-3 py-2">
          <p className="text-sm">Apps Tidewater replaced</p>
          <p className="text-sm font-medium">{money0(data.replaced_apps.annual_run_rate)}/yr</p>
        </div>
      )}
      <div className="mt-3 grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <AreaChart height={140} points={points} describe="Cumulative savings" />
        <div className="flex items-center gap-3">
          <Donut slices={slices} size={132} describe="Savings by type">
            <span className="text-xs text-muted">By type</span>
          </Donut>
          <ul className="min-w-0 text-[13px]">
            {slices.map((slice) => (
              <li key={slice.key} className="flex items-center gap-2 py-0.5">
                <span className="size-2 shrink-0 rounded-full" style={{ background: slice.color }} />
                <span className="truncate text-muted">{slice.label}</span>
                <span className="ml-auto font-medium">{money0(slice.value)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <ul className="mt-3">
        {data.items.map((item) => (
          <li key={item.entry_id} className="flex items-start justify-between gap-3 border-t py-2 text-sm">
            <span className="min-w-0">
              <span className="block truncate">{item.action}</span>
              <span className="text-[13px] text-muted">{formatShort(item.date)} · {item.type}{item.category && item.category !== item.type ? ` · ${item.category}` : ""}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className="font-medium">{money(item.one_time_value_usd + item.annual_value_usd)}</span>
              <Badge tone={item.status === "confirmed" ? "good" : "warn"}>{item.status === "confirmed" ? "Confirmed" : "Estimate"}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
