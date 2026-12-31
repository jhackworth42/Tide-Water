"use client";

import { BarChart } from "@/components/charts";
import { Button, Card, CardHead, Empty, Loading, PageHead, TableCard, td, th } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { money, money0 } from "@/lib/format";
import type { getCardBenefits } from "@/server/card-benefits";
import type { getMoneyBack } from "@/server/money-back";

type Benefits = Awaited<ReturnType<typeof getCardBenefits>>;
type Back = Awaited<ReturnType<typeof getMoneyBack>>;

export default function MoneyBackPage() {
  const benefits = useApi<Benefits>("/card-benefits");
  const back = useApi<Back>("/money-back");
  if (!benefits.data || !back.data) return <Loading error={benefits.error ?? back.error} retry={() => { void benefits.mutate(); void back.mutate(); }} />;
  const credits = benefits.data.cards.flatMap((card) => card.benefits.filter((benefit) => benefit.kind === "credit" && benefit.amount > 0).map((benefit) => ({
    card: card.name ?? card.product ?? card.account_id,
    mask: card.mask,
    ...benefit,
  })));
  const open = back.data.findings.filter((row) => row.status === "open");
  const refresh = () => { void back.mutate(); };

  return (
    <>
      <PageHead title="Money back" />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card><p className="text-sm text-muted">Open findings</p><p className="text-2xl font-semibold">{open.length}</p></Card>
        <Card><p className="text-sm text-muted">Trials ending</p><p className="text-2xl font-semibold">{back.data.trials.filter((row) => row.ending_soon).length}</p></Card>
        <Card><p className="text-sm text-muted">Price drops</p><p className="text-2xl font-semibold">{money0(back.data.price_watches.reduce((sum, row) => sum + Math.max(0, row.savings ?? 0), 0))}</p></Card>
        <Card><p className="text-sm text-muted">Settlements</p><p className="text-2xl font-semibold">{back.data.settlements.filter((row) => row.status === "candidate").length}</p></Card>
      </div>
      {credits.length > 0 && (
        <Card className="mb-4">
          <CardHead title="Credits left" />
          <BarChart
            stacked
            describe="Used and remaining card credits"
            format={money0}
            bars={credits.map((row) => ({
              key: row.benefit_id,
              label: row.name,
              values: [
                { name: "Used", value: row.used, color: "var(--chart-2, #3d7a6a)" },
                { name: "Left", value: Math.max(0, row.available - row.used), color: "var(--chart-1, #c4a46a)" },
              ],
            }))}
          />
        </Card>
      )}
      <TableCard label="Card credits">
        <thead><tr><th className={th}>Card</th><th className={th}>Credit</th><th className={th}>Used</th><th className={th}>Left</th><th className={th}>Days</th></tr></thead>
        <tbody>
          {credits.length === 0 ? <tr><td className={td} colSpan={5}>No card catalog</td></tr> : credits.map((row) => (
            <tr key={row.benefit_id} className="border-t">
              <td className={td}>{row.card}{row.mask ? ` · ${row.mask}` : ""}</td>
              <td className={td}>{row.name}{row.uncertain ? " · uncertain" : ""}</td>
              <td className={td}>{money(row.used)}</td>
              <td className={td}>{money(Math.max(0, row.available - row.used))}</td>
              <td className={td}>{row.current?.days_left ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </TableCard>
      <div className="mt-4">
        <TableCard label="Findings">
          <thead><tr><th className={th}>Kind</th><th className={th}>Merchant</th><th className={th}>Amount</th><th className={th}>Status</th><th className={th}></th></tr></thead>
          <tbody>
            {back.data.findings.length === 0 ? <tr><td className={td} colSpan={5}>None</td></tr> : back.data.findings.map((row) => (
              <tr key={row.finding_id} className="border-t">
                <td className={td}>{row.kind.replace("_", " ")}</td>
                <td className={td}>{row.merchant}</td>
                <td className={td}>{money(row.amount ?? 0)}</td>
                <td className={td}>{row.status}{row.recovered ? ` · ${money(row.recovered)}` : ""}</td>
                <td className={td}>
                  <span className="flex gap-2">
                    <Button size="sm" onClick={() => void send("PATCH", `/money-back/findings/${row.finding_id}`, { status: "dismissed" }, "Dismissed").then(refresh)}>Dismiss</Button>
                    {row.kind === "duplicate" && row.merchant && <Button size="sm" onClick={() => void send("PATCH", "/money-back/duplicate-rules", { merchant: row.merchant, never_duplicate: true }, "Never a duplicate").then(refresh)}>Never</Button>}
                    <Button size="sm" onClick={() => void send("PATCH", `/money-back/findings/${row.finding_id}`, { status: "claimed" }, "Claimed").then(refresh)}>Claim</Button>
                    <Button size="sm" onClick={() => void send("PATCH", `/money-back/findings/${row.finding_id}`, { status: "recovered", recovered: row.amount ?? 0 }, "Recovered").then(refresh)}>Recovered</Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      </div>
      <div className="mt-4">
        <TableCard label="Return windows">
          <thead><tr><th className={th}>Merchant</th><th className={th}>Days</th></tr></thead>
          <tbody>
            {back.data.return_windows.map((row) => (
              <tr key={row.merchant} className="border-t"><td className={td}>{row.merchant}</td><td className={td}>{row.days}</td></tr>
            ))}
            <tr className="border-t"><td className={td}>default</td><td className={td}>30</td></tr>
          </tbody>
        </TableCard>
      </div>
      <div className="mt-4">
        <TableCard label="Trials">
          <thead><tr><th className={th}>Service</th><th className={th}>Ends</th><th className={th}>After</th><th className={th}>Card</th><th className={th}>Status</th></tr></thead>
          <tbody>
            {back.data.trials.length === 0 ? <tr><td className={td} colSpan={5}>No trials</td></tr> : back.data.trials.map((row) => (
              <tr key={row.trial_id} className="border-t">
                <td className={td}>{row.service}{row.ending_soon ? " · ending" : ""}</td>
                <td className={td}>{row.ends_on}</td>
                <td className={td}>{row.price_after == null ? "–" : money(row.price_after)}</td>
                <td className={td}>{row.card ?? "–"}</td>
                <td className={td}>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      </div>
      <div className="mt-4">
        <TableCard label="Price watch">
          <thead><tr><th className={th}>Item</th><th className={th}>Paid</th><th className={th}>Now</th><th className={th}>Savings</th><th className={th}>Action</th></tr></thead>
          <tbody>
            {back.data.price_watches.length === 0 ? <tr><td className={td} colSpan={5}>Nothing watched</td></tr> : back.data.price_watches.map((row) => (
              <tr key={row.watch_id} className="border-t">
                <td className={td}>{row.item ?? row.route ?? row.airline ?? row.merchant}</td>
                <td className={td}>{money(row.price_paid)}</td>
                <td className={td}>{row.latest_price == null ? "–" : money(row.latest_price)}</td>
                <td className={td}>{row.savings == null ? "–" : money(row.savings)}</td>
                <td className={td}>{row.action}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      </div>
      <div className="mt-4">
        {back.data.settlements.length === 0 ? (
          <Card><CardHead title="Settlements" /><Empty title="No settlements">Candidates added by an outside routine show up here.</Empty></Card>
        ) : (
          <TableCard label="Settlements">
            <thead><tr><th className={th}>Name</th><th className={th}>Deadline</th><th className={th}>Payout</th><th className={th}>Status</th></tr></thead>
            <tbody>
              {back.data.settlements.map((row) => (
                <tr key={row.settlement_id} className="border-t">
                  <td className={td}>{row.name}</td>
                  <td className={td}>{row.deadline ?? "–"}</td>
                  <td className={td}>{row.estimated_payout == null ? "–" : money(row.estimated_payout)}</td>
                  <td className={td}>{row.status}</td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
      </div>
    </>
  );
}
