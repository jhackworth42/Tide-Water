"use client";

import { useState } from "react";
import { BarChart, PALETTE } from "@/components/charts";
import { Button, Card, CardHead, Loading, PageHead, TableCard, td, th } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { formatMonthShort } from "@/lib/dates";
import { money, money0, percent } from "@/lib/format";
import type { getInvestingContributions } from "@/server/investing-contributions";

type Data = Awaited<ReturnType<typeof getInvestingContributions>>;
const COLUMNS = [
  ["fidelity", "Fidelity"],
  ["robinhood", "Robinhood"],
  ["coinbase", "Coinbase"],
  ["kraken", "Kraken"],
  ["roth_ira", "Roth IRA"],
  ["401k", "401(k)"],
] as const;

export default function InvestingPage() {
  const [year, setYear] = useState(2026);
  const [split, setSplit] = useState<"all" | "automatic" | "manual">("all");
  const { data, error, mutate } = useApi<Data>(`/investing-contributions?year=${year}`);
  const [account, setAccount] = useState<"roth_ira" | "401k" | "other">("roth_ira");
  const [month, setMonth] = useState("");
  const [amount, setAmount] = useState("");
  const [automatic, setAutomatic] = useState(false);
  const [note, setNote] = useState("");
  if (!data) return <Loading error={error} retry={() => mutate()} />;

  const bars = data.by_month.map((row) => ({
    key: row.month,
    label: formatMonthShort(`${row.month}-01`),
    values: split === "all"
      ? COLUMNS.map(([key, label], i) => ({ name: label, value: row[key], color: PALETTE[i % PALETTE.length] }))
      : [{ name: split === "automatic" ? "Automatic" : "Manual", value: row[split], color: split === "automatic" ? "var(--good)" : "var(--accent)" }],
  }));

  return (
    <>
      <PageHead title="Investing" sub={String(year)}>
        <select aria-label="Year" className="rounded-lg border bg-surface px-2 py-1 text-sm" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[2026, 2025].map((value) => <option key={value}>{value}</option>)}
        </select>
      </PageHead>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card><p className="text-sm text-muted">Invested</p><p className="text-2xl font-semibold">{money0(data.totals.invested)}</p></Card>
        <Card><p className="text-sm text-muted">Automatic</p><p className="text-2xl font-semibold">{data.totals.automatic_share == null ? "–" : percent(data.totals.automatic_share, 0)}</p></Card>
        <Card><p className="text-sm text-muted">Per month</p><p className="text-2xl font-semibold">{data.totals.average_per_month == null ? "–" : money0(data.totals.average_per_month)}</p></Card>
        <Card><p className="text-sm text-muted">Biggest month</p><p className="text-2xl font-semibold">{money0(data.totals.biggest_month_amount)}</p></Card>
      </div>
      <Card className="mb-4">
        <CardHead title="By month" action={
          <div className="flex gap-1">
            {(["all", "automatic", "manual"] as const).map((value) => (
              <Button key={value} size="sm" tone={split === value ? "accent" : "quiet"} onClick={() => setSplit(value)}>{value === "all" ? "All" : value === "automatic" ? "Automatic" : "Manual"}</Button>
            ))}
          </div>
        } />
        <BarChart stacked height={240} describe="Investing contributions by month" bars={bars} />
        <p className="mt-2 text-sm text-muted">Automatic {money0(data.totals.automatic)} · Manual {money0(data.totals.manual)}{data.totals.unclassified ? ` · Unclassified ${money0(data.totals.unclassified)}` : ""}</p>
      </Card>
      <TableCard label="Contributions by month">
        <thead><tr><th className={th}>Month</th>{COLUMNS.map(([, label]) => <th key={label} className={th}>{label}</th>)}<th className={th}>Total</th></tr></thead>
        <tbody>
          {data.by_month.map((row) => (
            <tr key={row.month} className="border-t">
              <td className={td}>{formatMonthShort(`${row.month}-01`)}</td>
              {COLUMNS.map(([key]) => <td key={key} className={td}>{row[key] ? money(row[key]) : "–"}</td>)}
              <td className={td}>{money(row.total)}</td>
            </tr>
          ))}
          <tr className="border-t font-medium">
            <td className={td}>Year</td>
            {COLUMNS.map(([key]) => <td key={key} className={td}>{money(data.by_platform.find((row) => row.column === key)?.total ?? 0)}</td>)}
            <td className={td}>{money(data.totals.invested)}</td>
          </tr>
        </tbody>
      </TableCard>
      {data.totals.unallocated_roth > 0 && <p className="mt-2 text-sm text-muted">Roth IRA {money0(data.totals.unallocated_roth)} has no month. It may overlap Robinhood transfers.</p>}
      <Card className="mt-4">
        <CardHead title="Add contribution" />
        <form className="grid gap-2 sm:grid-cols-5" onSubmit={async (event) => {
          event.preventDefault();
          await send("POST", "/investing-contributions/manual", {
            account, year, month: month ? Number(month) : null, amount: Number(amount), automatic, note: note || null,
          }, "Contribution saved");
          setAmount("");
          setNote("");
          await mutate();
        }}>
          <select aria-label="Account" className="rounded-lg border bg-surface px-2 py-2 text-sm" value={account} onChange={(e) => setAccount(e.target.value as typeof account)}>
            <option value="roth_ira">Roth IRA</option>
            <option value="401k">401(k)</option>
            <option value="other">Other</option>
          </select>
          <input aria-label="Month" className="rounded-lg border bg-surface px-2 py-2 text-sm" placeholder="Month" inputMode="numeric" value={month} onChange={(e) => setMonth(e.target.value)} />
          <input aria-label="Amount" className="rounded-lg border bg-surface px-2 py-2 text-sm" placeholder="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={automatic} onChange={(e) => setAutomatic(e.target.checked)} /> Automatic</label>
          <Button type="submit" tone="accent">Add</Button>
          <input aria-label="Note" className="rounded-lg border bg-surface px-2 py-2 text-sm sm:col-span-5" placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} />
        </form>
      </Card>
    </>
  );
}
