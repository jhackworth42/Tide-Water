"use client";

import { ArrowLeft, Pencil } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { AccountModal } from "@/components/account-form";
import { StaleBadge } from "@/components/stale-badge";
import { AreaChart } from "@/components/charts";
import { CreditList } from "@/components/credits";
import { TransactionModal, TransactionRow } from "@/components/transaction";
import { Button, Card, CardHead, cn, Empty, Loading, Modal, PageHead, Progress, Segmented } from "@/components/ui";
import { qs, send, useApi } from "@/lib/api";
import { formatFull, formatShort, RANGES, rangeStart, type Range } from "@/lib/dates";
import { money, percent, price, quantity, signed, titleCase } from "@/lib/format";
import { useStored, useToday } from "@/lib/hooks";
import { KIND_COLOR, KIND_LABEL } from "@/lib/kinds";
import type { Account } from "@/server/accounts";
import type { CardCredit } from "@/server/credits";
import type { Holding } from "@/server/investments";
import type { Transaction } from "@/server/transactions";

type Detail = Account & { history: { date: string; balance: number }[] };

export default function AccountPage() {
  const id = decodeURIComponent(useParams<{ id: string }>().id);
  const router = useRouter();
  const today = useToday();
  const [range, setRange] = useStored<Range>("account-range", "6M");
  const [at, setAt] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { data: a, error, mutate } = useApi<Detail>(`/accounts/${encodeURIComponent(id)}`, { keepPreviousData: false });
  const { data: txns } = useApi<{ items: Transaction[]; total: number }>(`/transactions${qs({ account_id: id, limit: 12 })}`);
  const invests = a?.kind === "investment" || a?.kind === "crypto";
  const { data: holdings } = useApi<{ items: Holding[] }>(invests ? `/holdings${qs({ account_id: id })}` : null);
  const { data: credits } = useApi<{ items: CardCredit[] }>(a?.kind === "credit" ? `/card-credits${qs({ account_id: id })}` : null);
  if (!a || !today) return <Loading error={error} retry={() => mutate()} />;

  const start = rangeStart(range, today) ?? "";
  const inRange = a.history.filter((h) => h.date >= start);
  const before = a.history.filter((h) => h.date < start).at(-1);
  const points = before ? [{ date: start, balance: before.balance }, ...inRange] : inRange;
  const point = at === null ? null : points[Math.min(at, points.length - 1)];
  const value = point?.balance ?? a.balance;
  const change = points.length > 1 ? value - points[0].balance : 0;
  const owed = a.kind === "credit" || a.kind === "loan";

  const facts: [string, string | null][] = [
    ["Institution", a.institution],
    ["Account number", a.last4 && `Ends in ${a.last4}`],
    ["Type", a.account_type ? titleCase(a.account_type) : KIND_LABEL[a.kind]],
    ["APR", a.apr !== null ? `${a.apr}%` : null],
    ["Annual fee", a.annual_fee !== null ? money(a.annual_fee) : null],
    ["Synced from", a.source === "sample" ? "Sample data" : a.source ? titleCase(a.source) : null],
    ["Balance as of", a.balance_date && formatFull(a.balance_date)],
    ["Account ID", a.account_id],
  ];

  return (
    <>
      <Link href="/" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-text"><ArrowLeft className="size-4" /> Home</Link>
      <PageHead title={a.name} sub={[a.institution, a.active ? null : "Closed"].filter(Boolean).join(", ")}>
        <Button onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>
      </PageHead>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-muted">{owed ? "Owed" : "Balance"}{point && ` on ${formatFull(point.date)}`}</p>
              <p className="text-3xl font-semibold tracking-tight">{money(value)}</p>
              <div className="mt-1"><StaleBadge date={a.balance_date} /></div>
              {points.length > 1 && (
                <p className={cn("mt-1 text-sm font-medium", change === 0 ? "text-muted" : change > 0 === owed ? "text-bad" : "text-good")}>
                  {signed(change)} <span className="font-normal text-muted">since {formatShort(points[0].date)}</span>
                </p>
              )}
            </div>
            <Segmented label="Range" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
          </div>
          <div className="mt-4">
            {points.length > 1
              ? <AreaChart height={270} points={points.map((p) => ({ label: formatShort(p.date), value: p.balance }))} onHover={setAt} color={KIND_COLOR[a.kind]} describe={`${a.name} balance over time`} />
              : <Empty title="No history for this range">Each sync or edit adds a balance to this chart.</Empty>}
          </div>
        </Card>
        <Card>
          {a.kind === "credit" && a.credit_limit !== null && (
            <div className="mb-4 border-b pb-4">
              <div className="mb-2 flex justify-between text-sm"><span className="text-muted">Limit used</span><span className="font-medium">{percent(a.utilization, 0)} of {money(a.credit_limit)}</span></div>
              <Progress value={a.utilization ?? 0} color={(a.utilization ?? 0) <= 0.33 ? "var(--good)" : (a.utilization ?? 0) > 0.7 ? "var(--bad)" : "var(--warn)"} label="Limit used" />
            </div>
          )}
          <dl className="space-y-2.5 text-sm">
            {([
              ["Statement balance", a.statement_balance !== null ? money(a.statement_balance) : null],
              ["Minimum payment", a.minimum_payment !== null ? money(a.minimum_payment) : null],
              ["Payment due", a.next_due_date && formatShort(a.next_due_date)],
              ["Statement closes", a.next_statement_date && formatShort(a.next_statement_date)],
              ...facts,
            ] as [string, string | null][]).filter(([, v]) => v).map(([label, v]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="shrink-0 text-muted">{label}</dt>
                <dd className="min-w-0 break-words text-right font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {a.notes && <p className="mt-4 border-t pt-4 text-sm text-muted">{a.notes}</p>}
        </Card>

        {credits && credits.items.length > 0 && (
          <Card className="lg:col-span-3"><CardHead title="Card credits" /><CreditList items={credits.items} /></Card>
        )}
        {holdings && holdings.items.length > 0 && (
          <Card className="lg:col-span-3">
            <CardHead title="Holdings" action={<Link href="/investments?tab=holdings" className="text-[13px] font-medium text-accent hover:underline">All holdings</Link>} />
            <ul className="-mb-2">
              {holdings.items.map((h) => (
                <li key={h.asset} className="flex items-center gap-3 border-t py-2.5 text-sm">
                  <span className="min-w-0 flex-1"><span className="font-medium">{h.asset}</span> <span className="text-muted">{h.asset_name}</span></span>
                  <span className="hidden text-muted sm:inline">{quantity(h.quantity)}{h.price !== null && ` at ${price(h.price)}`}</span>
                  <span className="w-28 text-right font-medium">{money(h.value)}</span>
                  <span className={cn("w-24 text-right", h.gain === null ? "text-muted" : h.gain < 0 ? "text-bad" : "text-good")}>{h.gain === null ? "" : signed(h.gain)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <section className="lg:col-span-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="font-semibold">Recent transactions</h2>
            {txns && txns.total > 0 && <Link href={`/transactions${qs({ account_id: id })}`} className="text-[13px] font-medium text-accent hover:underline">See all {txns.total}</Link>}
          </div>
          {txns && txns.total === 0 ? (
            <Card><Empty title="No transactions">{invests ? "Buys, sells and transfers for this account are under Investments." : "They'll show up here once they sync."}</Empty></Card>
          ) : (
            <ul className="overflow-hidden rounded-2xl border bg-surface">
              {txns?.items.map((t) => <TransactionRow key={t.transaction_id} t={t} onOpen={setOpen} showDate showAccount={false} />)}
            </ul>
          )}
        </section>
      </div>
      <AccountModal open={editing} account={a} onClose={() => setEditing(false)} onDelete={() => { setEditing(false); setDeleting(true); }} />
      <Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete ${a.name}?`}>
        <p className="text-sm text-muted">This deletes its transactions, balances, trades, positions and card credits too, and can&apos;t be undone.{a.source === "wallet" && " The wallet stops syncing too."} To keep the history, edit the account and turn off Open instead.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button tone="quiet" onClick={() => setDeleting(false)}>Keep it</Button>
          <Button tone="danger" onClick={async () => {
            router.push("/");
            await send("DELETE", `/accounts/${encodeURIComponent(id)}`, undefined, "Account deleted");
          }}>Delete everything</Button>
        </div>
      </Modal>
      <TransactionModal id={open} onClose={() => setOpen(null)} />
    </>
  );
}
