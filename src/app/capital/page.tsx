"use client";

import { BarChart, PALETTE, StackBar } from "@/components/charts";
import { Card, CardHead, Empty, Loading, PageHead, TableCard, td, th } from "@/components/ui";
import { useApi } from "@/lib/api";
import { formatMonthShort, formatShort } from "@/lib/dates";
import { money, money0, percent } from "@/lib/format";
import type { getCapitalFlows } from "@/server/capital";

type Flows = Awaited<ReturnType<typeof getCapitalFlows>>;

export default function CapitalPage() {
  const { data, error, mutate } = useApi<Flows>("/capital-flows");
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const colors = new Map(data.by_platform.map((row, i) => [row.destination_id, PALETTE[i % PALETTE.length]]));
  const bars = data.by_month.map((month) => ({
    key: month.month,
    label: formatMonthShort(`${month.month}-01`),
    values: [
      ...(month.variant_in > 0 ? [{ name: "Variant", value: month.variant_in, color: "var(--good)" }] : []),
      ...month.platforms.map((platform) => ({
        name: platform.label,
        value: Math.max(0, platform.net),
        color: colors.get(platform.destination_id) ?? "var(--accent)",
      })),
    ],
  }));
  const flowTotal = data.by_platform.reduce((sum, row) => sum + Math.max(0, row.net_contributed), 0);

  return (
    <>
      <PageHead title="Capital" sub={data.data_start ? `Since ${formatShort(data.data_start)}` : undefined} />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card><p className="text-sm text-muted">Net in</p><p className="text-2xl font-semibold">{money0(data.totals.net_contributed)}</p></Card>
        <Card><p className="text-sm text-muted">Value</p><p className="text-2xl font-semibold">{money0(data.totals.current_value)}</p></Card>
        <Card><p className="text-sm text-muted">{data.totals.return_label}</p><p className="text-2xl font-semibold">{data.totals.gain == null ? "–" : money0(data.totals.gain)}</p></Card>
        <Card><p className="text-sm text-muted">{data.totals.history_incomplete ? "History incomplete" : "XIRR"}</p><p className="text-2xl font-semibold">{data.totals.xirr == null ? "–" : percent(data.totals.xirr)}</p></Card>
      </div>
      <Card className="mb-4">
        <CardHead title="Money in and out" />
        <StackBar
          describe="Income, spending, capital, and cash"
          slices={[
            { key: "payroll", label: "Payroll", value: data.money.income.payroll, color: "var(--good)" },
            { key: "variant", label: "Variant", value: data.money.income.variant, color: "var(--accent)" },
            { key: "other", label: "Other income", value: data.money.income.other, color: "var(--muted)" },
          ]}
        />
        <ul className="mt-3 space-y-1 text-sm">
          <li className="flex justify-between"><span>Income</span><span>{money0(data.money.income.total)}</span></li>
          <li className="flex justify-between"><span>Spending</span><span>{money0(data.money.spending)}</span></li>
          <li className="flex justify-between"><span>Taxes</span><span>{money0(data.money.taxes)}</span></li>
          {data.money.capital.filter((row) => row.net !== 0).map((row) => (
            <li key={row.destination_id} className="flex justify-between"><span>{row.label}</span><span>{money0(row.net)}</span></li>
          ))}
          <li className="flex justify-between"><span>Cash savings</span><span>{data.money.cash_savings_change == null ? "–" : money0(data.money.cash_savings_change)}</span></li>
        </ul>
      </Card>
      <Card>
        <CardHead title="By month" />
        {bars.length === 0 ? <Empty title="No capital flows yet">Brokerage and exchange transfers show up here.</Empty> : (
          <BarChart stacked height={220} describe="Capital sent by platform" bars={bars} />
        )}
      </Card>
      {flowTotal > 0 && (
        <Card className="mt-4">
          <CardHead title="Where it went" />
          <StackBar
            describe="Share of net contributions"
            slices={data.by_platform.filter((row) => row.net_contributed > 0).map((row) => ({
              key: row.destination_id, label: row.label, value: row.net_contributed, color: colors.get(row.destination_id) ?? "var(--accent)",
            }))}
          />
          <ul className="mt-3 space-y-1 text-sm">
            {data.by_platform.filter((row) => row.net_contributed > 0).map((row) => (
              <li key={row.destination_id} className="flex justify-between gap-3">
                <span className="flex items-center gap-2"><span className="size-2 rounded-full" style={{ background: colors.get(row.destination_id) }} />{row.label}</span>
                <span>{money0(row.net_contributed)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mt-4">
        <TableCard label="Platforms">
          <thead><tr><th className={th}>Platform</th><th className={th}>Net in</th><th className={th}>Value</th><th className={th}>Gain</th><th className={th}>XIRR</th></tr></thead>
          <tbody>
            {data.by_platform.map((row) => (
              <tr key={row.destination_id} className="border-t">
                <td className={td}>{row.label}</td>
                <td className={td}>{money(row.net_contributed)}</td>
                <td className={td}>{money(row.current_value)}</td>
                <td className={td}>{row.gain == null ? "–" : money(row.gain)} <span className="text-muted">{row.history_incomplete ? `vs cost basis${row.cost_coverage != null && row.cost_coverage < 0.999 ? ` · ${percent(row.cost_coverage, 0)} covered` : ""}` : row.gain_pct == null ? "" : percent(row.gain_pct, 0)}</span></td>
                <td className={td}>{row.history_incomplete ? "History incomplete" : row.xirr == null ? "–" : percent(row.xirr)}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      </div>
      {data.money.spending_categories.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Top spending categories" />
          <ul className="text-sm">
            {data.money.spending_categories.map((row) => (
              <li key={row.name} className="flex justify-between gap-3 border-t py-2 first:border-0">
                <span>{row.name}</span>
                <span className="text-muted">{money(row.spent)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data.unmapped.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Unmapped transfers" />
          <ul className="text-sm">
            {data.unmapped.slice(0, 8).map((row) => (
              <li key={row.merchant} className="flex justify-between gap-3 border-t py-2 first:border-0">
                <span className="truncate">{row.merchant}</span>
                <span className="text-muted">{money(row.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
