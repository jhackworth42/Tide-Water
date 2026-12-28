"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CreditList, CreditModal } from "@/components/credits";
import { Badge, Button, Card, CardHead, Empty, Loading, PageHead, Progress, Segmented, Stat } from "@/components/ui";
import { useApi } from "@/lib/api";
import { diffDays, formatShort } from "@/lib/dates";
import { money, money0, percent } from "@/lib/format";
import { groupBy } from "@/lib/group";
import { useStored, useToday } from "@/lib/hooks";
import type { Account } from "@/server/accounts";
import type { getCardCredits } from "@/server/credits";

type Credits = Awaited<ReturnType<typeof getCardCredits>>;

export default function CardsPage() {
  const today = useToday();
  const { data: cards, error, mutate } = useApi<{ items: Account[] }>("/accounts?kind=credit");
  const { data: credits } = useApi<Credits>("/card-credits");
  const [show, setShow] = useStored<"available" | "all">("credits-shown", "available");
  const [adding, setAdding] = useState(false);
  if (!cards || !credits || !today) return <Loading error={error} retry={() => mutate()} />;

  const limited = cards.items.filter((c) => c.credit_limit);
  const limit = limited.reduce((s, c) => s + (c.credit_limit ?? 0), 0);
  const owed = cards.items.reduce((s, c) => s + c.balance, 0);
  const used = limited.reduce((s, c) => s + c.balance, 0);
  const visible = credits.items.filter((c) => show === "all" || c.status === "available");
  return (
    <>
      <PageHead title="Cards & credits">
        <Button tone="accent" disabled={cards.items.length === 0} onClick={() => setAdding(true)}><Plus className="size-4" /> Add credit</Button>
      </PageHead>
      {cards.items.length === 0 ? (
        <Card><Empty title="No credit cards yet" action={<Link href="/accounts" className="text-sm font-medium text-accent hover:underline">Go to accounts</Link>}>Add a credit card account to track its limit, due dates and perks.</Empty></Card>
      ) : (
        <>
          <Card>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Owed" value={money0(owed)} />
              <Stat label="Limit used" value={percent(limit > 0 ? used / limit : null, 0)} hint={<span className="text-muted">of {money0(limit)}</span>} />
              <Stat label="Credits left to use" value={money0(credits.totals.remaining)} tone="good" />
              <Stat label="Expiring in 30 days" value={money0(credits.totals.expiring_30d)} />
            </dl>
          </Card>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {cards.items.map((c) => {
              const days = c.next_due_date ? diffDays(today, c.next_due_date) : null;
              return (
                <li key={c.account_id}>
                  <Link href={`/accounts/${encodeURIComponent(c.account_id)}`} className="block h-full rounded-2xl border bg-surface p-4 transition-colors hover:border-muted/50">
                    <span className="flex justify-between gap-3">
                      <span className="min-w-0"><span className="block truncate font-medium">{c.name}</span><span className="block text-[13px] text-muted">{[c.institution, c.last4].filter(Boolean).join(" ")}</span></span>
                      {days !== null && <span><Badge tone={days <= 5 ? "warn" : "plain"}>Due {days === 0 ? "today" : formatShort(c.next_due_date!)}</Badge></span>}
                    </span>
                    <span className="mt-4 block text-2xl font-semibold tracking-tight">{money(c.balance)}</span>
                    {c.credit_limit !== null && (
                      <>
                        <Progress className="mt-3 h-1.5" value={c.utilization ?? 0} color={(c.utilization ?? 0) <= 0.33 ? "var(--good)" : (c.utilization ?? 0) > 0.7 ? "var(--bad)" : "var(--warn)"} label={`${c.name} limit used`} />
                        <span className="mt-1.5 block text-[13px] text-muted">{percent(c.utilization, 0)} of {money0(c.credit_limit)}</span>
                      </>
                    )}
                    <span className="mt-3 flex flex-wrap justify-between gap-x-3 border-t pt-3 text-[13px] text-muted">
                      {c.statement_balance !== null && <span>Statement {money(c.statement_balance)}</span>}
                      {c.next_statement_date && <span>Closes {formatShort(c.next_statement_date)}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className="mb-3 mt-8 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Credits and perks</h2>
              <p className="text-sm text-muted">Worth {money0(credits.totals.annual_value)} a year. {money0(credits.totals.used)} used this period.</p>
            </div>
            <Segmented label="Credits shown" value={show} onChange={setShow} options={[{ value: "available", label: "Left to use" }, { value: "all", label: "All" }]} />
          </div>
          {visible.length === 0 ? (
            <Card><Empty title={credits.items.length ? "Every credit is used" : "No credits yet"} action={<Button onClick={() => setAdding(true)}>Add credit</Button>}>Track airline, hotel, dining and other perks so none expire unused.</Empty></Card>
          ) : (
            <div className="space-y-4">
              {[...groupBy(visible, (c) => c.account_id)].map(([id, items]) => (
                <Card key={id}>
                  <CardHead title={items[0].account_name ?? id} action={<span className="text-sm text-muted">{money0(items.reduce((s, c) => s + (c.status === "available" ? c.remaining : 0), 0))} left</span>} />
                  <CreditList items={items} />
                </Card>
              ))}
            </div>
          )}
        </>
      )}
      <CreditModal open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
