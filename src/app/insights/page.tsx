"use client";

import { ArrowRight, CircleCheck, CornerDownLeft, Info, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { BarChart } from "@/components/charts";
import { Button, Card, CardHead, cn, Empty, Loading, PageHead, Stat } from "@/components/ui";
import { useApi } from "@/lib/api";
import { money0, percent, titleCase } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import type { Answer } from "@/server/ask";
import type { getInsights, Insight } from "@/server/insights";
import useSWR from "swr";

const TONE: Record<Insight["tone"], [LucideIcon, string]> = {
  bad: [TriangleAlert, "text-bad"], warn: [TriangleAlert, "text-warn"], good: [CircleCheck, "text-good"], info: [Info, "text-accent"],
};

export default function InsightsPage() {
  const { data, error, mutate } = useApi<Awaited<ReturnType<typeof getInsights>>>("/insights");
  return (
    <>
      <PageHead title="Insights" />
      <Ask />
      {!data ? <div className="mt-4"><Loading error={error} retry={() => mutate()} /></div> : (
        <div className="mt-4 grid items-start gap-4 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <CardHead title="Worth a look" />
            {data.insights.length === 0 ? <Empty title="Nothing stands out">Check back after a few more transactions.</Empty> : (
              <ul className="-mb-2">
                {data.insights.map((i) => {
                  const [Icon, color] = TONE[i.tone];
                  return (
                    <li key={i.id} className="border-t">
                      <Link href={i.href} className="-mx-2 flex items-start gap-3 rounded-lg px-2 py-3 hover:bg-raised/60">
                        <Icon className={cn("mt-0.5 size-4.5 shrink-0", color)} aria-hidden />
                        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{i.title}</span><span className="mt-0.5 block text-sm text-muted">{i.detail}</span></span>
                        <ArrowRight className="mt-1 size-4 shrink-0 text-muted" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <div className="space-y-4 lg:col-span-2">
            <Card>
              <dl className="grid grid-cols-2 gap-4">
                <Stat label="Saved last month" value={percent(data.summary.savings_rate, 0)} />
                <Stat label="Usual rate" value={percent(data.summary.average_savings_rate, 0)} />
                <Stat label="Spent, last 30 days" value={money0(data.summary.last_30_days_spending)} />
                <Stat label="30 days before" value={money0(data.summary.previous_30_days_spending)} />
                <Stat label="Unused card credits" value={money0(data.summary.unused_credits)} />
                <Stat label="Subscriptions a month" value={money0(data.summary.subscriptions_monthly)} />
              </dl>
            </Card>
            <Ranked title="Top categories, last 30 days" rows={data.top_categories.map((c) => ({ key: c.category_id ?? "none", label: c.name, value: c.spent, color: c.color }))} />
            <Ranked title="Top merchants, last 30 days" rows={data.top_merchants.map((m) => ({ key: m.merchant, label: m.merchant, value: m.spent, color: "var(--accent)" }))} />
          </div>
        </div>
      )}
    </>
  );
}

function Ranked({ title, rows }: { title: string; rows: { key: string; label: string; value: number; color: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHead title={title} />
      <ul className="space-y-2.5 text-sm">
        {rows.map((r) => (
          <li key={r.key}>
            <span className="flex justify-between gap-3"><span className="truncate">{r.label}</span><span className="font-medium">{money0(r.value)}</span></span>
            <span className="mt-1 block h-1.5 rounded-full bg-raised"><span className="block h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: r.color }} /></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

async function askServer([, question]: [string, string]): Promise<Answer> {
  const res = await fetch("/api/v1/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error.message);
  return body;
}

function Ask() {
  const [params, setQuery] = useQuery();
  const question = params.get("q") ?? "";
  const [text, setText] = useState(question);
  const [seen, setSeen] = useState(question);
  if (question !== seen) {
    setSeen(question);
    setText(question);
  }
  const { data: examples } = useApi<{ examples: string[] }>("/ask/examples");
  const { data: a, error, isLoading } = useSWR(question ? ["ask", question] : null, askServer);
  return (
    <Card>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) setQuery({ q: text.trim() }); }}>
        <input aria-label="Ask about your finances" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about your finances" maxLength={300}
          className="h-11 min-w-0 flex-1 rounded-xl border bg-bg px-4 text-[15px] outline-none focus:border-accent" />
        <Button type="submit" tone="accent" className="h-11 rounded-xl" disabled={!text.trim()} aria-label="Ask">
          {isLoading ? <LoaderCircle className="size-4 animate-spin" /> : <CornerDownLeft className="size-4" />} Ask
        </Button>
      </form>
      {error && <p className="mt-4 text-sm text-bad" role="alert">{(error as Error).message}</p>}
      {a && (
        <div className="mt-5" aria-live="polite" data-testid="answer">
          <p className="max-w-prose text-lg font-medium leading-snug">{a.answer}</p>
          {Object.values(a.understood).some(Boolean) && (
            <p className="mt-1.5 text-[13px] text-muted">Read as {Object.entries(a.understood).filter(([, v]) => v).map(([k, v]) => `${titleCase(k).toLowerCase()}: ${v}`).join(", ")}</p>
          )}
          {a.chart && a.chart.length > 1 && (
            <div className="mt-4"><BarChart height={170} describe="Chart for this answer" bars={a.chart.map((c, i) => ({ key: `${i}`, label: c.label, values: [{ name: "Amount", value: c.value, color: "var(--accent)" }] }))} /></div>
          )}
          {a.rows.length > 0 && (
            <ul className="mt-4 text-sm">
              {a.rows.map((r, i) => {
                const body = <><span className="min-w-0 flex-1 truncate">{r.label} {r.hint && <span className="text-muted">{r.hint}</span>}</span><span className="font-medium">{r.value}</span></>;
                return <li key={i} className="border-t">{r.href ? <Link href={r.href} className="flex gap-3 py-2 hover:underline">{body}</Link> : <span className="flex gap-3 py-2">{body}</span>}</li>;
              })}
            </ul>
          )}
          {a.link && <Link href={a.link.href} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">{a.link.label} <ArrowRight className="size-3.5" /></Link>}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {examples?.examples.filter((e) => e !== question).slice(0, a ? 4 : 8).map((e) => (
          <button key={e} type="button" onClick={() => setQuery({ q: e })} className="rounded-full border px-3 py-1.5 text-left text-[13px] text-muted hover:bg-raised hover:text-text">{e}</button>
        ))}
      </div>
    </Card>
  );
}
