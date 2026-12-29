"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { AreaChart } from "@/components/charts";
import { TransactionModal, TransactionRow } from "@/components/transaction";
import { cn } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { diffDays, formatFull, formatMonth, formatShort, RANGES, type Range } from "@/lib/dates";
import { bankKind, investmentDrivers, type DriverBasis } from "@/lib/flight-deck";
import { money, money0, percent, signed0, signedPercent } from "@/lib/format";
import type { BankAlert, CardFunding } from "@/lib/bank-alerts";
import type { getBankAlerts } from "@/server/bank-alerts";
import type { Account } from "@/server/accounts";
import type { Holding } from "@/server/investments";
import type { getOverview } from "@/server/overview";
import type { listTransactions } from "@/server/transactions";

type Overview = Awaited<ReturnType<typeof getOverview>>;

export type OverviewLayout = "classic" | "flight";
export const LAYOUT_KEY = "tidewater-overview-layout";
/** Set once after the saved layout is moved to Flight Deck. Later Classic choices stay. */
export const LAYOUT_DEFAULT_KEY = "tidewater-overview-layout-flight-default";

/** Flight Deck is the default. A browser that already saved Classic is moved over once. */
export function readOverviewLayout(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">): OverviewLayout {
  if (storage.getItem(LAYOUT_DEFAULT_KEY) !== "1") {
    storage.removeItem(LAYOUT_KEY);
    storage.setItem(LAYOUT_DEFAULT_KEY, "1");
    return "flight";
  }
  return storage.getItem(LAYOUT_KEY) === "classic" ? "classic" : "flight";
}

const tone = (v: number) => v < 0 ? "fd-negative" : v > 0 ? "fd-positive" : "";
const accountHref = (id: string) => `/accounts/${encodeURIComponent(id)}`;

function More({ href, children }: { href: string; children: ReactNode }) {
  return <Link className="fd-more" href={href}>{children} <span aria-hidden>→</span></Link>;
}
function Section({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cn("fd-section", className)}><div className="fd-section-head"><h2>{title}</h2>{action}</div>{children}</section>;
}
function Note({ children }: { children: ReactNode }) {
  return <p className="fd-note">{children}</p>;
}

function NetWorth({ data, range, onRange }: { data: Overview["net_worth"]; range: Range; onRange: (range: Range) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const point = at === null ? null : data.points[Math.min(at, data.points.length - 1)];
  const first = data.points[0];
  const recorded = point?.net ?? data.net_worth;
  const change = first ? recorded - first.net : null;
  return <Section title={point ? `Net worth · ${formatShort(point.date)}` : "Net worth"} action={
    <div className="fd-switch" role="group" aria-label="Net worth range">
      {RANGES.map((r) => <button type="button" key={r} aria-pressed={range === r} onClick={() => {setAt(null); onRange(r)}}>{r}</button>)}
    </div>
  } className="fd-wealth">
    {data.groups.length === 0 ? <Note>No accounts yet. <More href="/accounts">Add accounts</More></Note> : <>
      <div className="fd-balance" data-testid="net-worth">{money0(recorded)}</div>
      <div className="fd-context">
        <span>Assets <b>{money0(point?.assets ?? data.assets)}</b></span>
        <span>Liabilities <b>{money0(point?.liabilities ?? data.liabilities)}</b></span>
      </div>
      {data.points.length > 0 && <div className="fd-chart"><AreaChart points={data.points.map((p) => ({label: formatShort(p.date), value: p.net}))} height={205} onHover={setAt} describe="Recorded net worth over time. Use arrow keys to inspect each day." color="var(--accent)" /></div>}
      {first && change !== null && <div className="fd-chart-footer"><span>Since {formatShort(first.date)} <b>{signed0(change)}</b></span><span>Balance change · not investment return</span></div>}
    </>}
  </Section>;
}
function CashFlow({ data, date }: { data: Overview["cash_flow"]; date: string }) {
  const max = Math.max(0, data.income, data.spending, Math.abs(data.net), 1);
  return <Section title="Cash flow" action={<More href="/cash-flow">Details</More>}>
    <div className="fd-overline">{formatMonth(date)} · month to date</div>
    <div className="fd-flow-metrics">
      <div><span>Income</span><strong>{money0(data.income)}</strong></div>
      <div><span>Expenses</span><strong>{money0(data.spending)}</strong></div>
      <div><span>Surplus</span><strong className={tone(data.net)}>{signed0(data.net)}</strong></div>
    </div>
    <div className="fd-bars" aria-label="Income, expenses and surplus comparison">
      {([["Income", data.income, "fd-income"], ["Expenses", data.spending, "fd-expense"], ["Surplus", data.net, data.net < 0 ? "fd-loss" : "fd-surplus"]] as const).map(([name, amount, css]) =>
        <div key={name} className="fd-bar-row"><span>{name}</span><div className="fd-track"><i className={css} style={{width: `${Math.abs(amount) / max * 100}%`}} /></div><b>{name === "Surplus" ? signed0(amount) : money0(amount)}</b></div>
      )}
    </div>
    <div className="fd-savings"><span>Savings rate</span><b className={tone(data.net)}>{percent(data.savings_rate)}</b></div>
    <Note>All recorded income and expenses, excluding transfers and excluded transactions.</Note>
  </Section>;
}

type BankAlerts = Awaited<ReturnType<typeof getBankAlerts>>;

function AlertRow({ alert, today }: { alert: BankAlert; today: string }) {
  const labels = {
    shortfall: "Projected shortfall", buffer: "Below cash buffer", stale: "Refresh balance",
    unassigned: "Assign funding account", unknown_amount: "Confirm payment amount", due: "Upcoming payments",
  };
  const status = alert.severity === "urgent" ? "fd-negative" : alert.severity === "warning" ? "fd-warning" : "";
  const risk = alert.kind === "shortfall" || alert.kind === "buffer";
  return <li className="fd-alert-row">
    <div><b className={status}>{labels[alert.kind]} · {alert.name}</b>
      {alert.kind === "stale" ? <small>{alert.date ? `Last balance: ${formatShort(alert.date)}` : "No balance recorded"}</small> :
        <small>{alert.date ? `${risk ? "At risk from" : alert.payments.some((p) => p.date_estimated) ? "Estimated due" : "Due"} ${formatShort(alert.date)}` : ""}{risk && alert.start_by ? ` · ${alert.start_by <= today ? "Review transfer now" : `Start transfer by ${formatShort(alert.start_by)}`}` : ""}</small>}
      {alert.payments.length > 0 && <small>{alert.payments.map(p => `${p.name} · ${p.date_estimated ? "estimated " : ""}${formatShort(p.date)}${p.amount === null ? " · amount unknown" : " · "+money(p.amount)}${p.amount_source === "recorded_statement" ? " recorded statement" : p.amount_source === "recorded_minimum" ? " recorded minimum" : ""}`).join(" / ")}</small>}
    </div>
    <div className="fd-alert-value">
      {alert.amount !== null && <b className={status}>{money(alert.amount)}</b>}
      {risk && <small>Estimated top-up incl. buffer</small>}
      {alert.projected !== null && <small>After payments {money(alert.projected)}</small>}
    </div>
  </li>;
}

function BankAccounts({ today }: { today: string }) {
  const {data, error} = useApi<{items: Account[]}>("/accounts", {refreshInterval: 60_000});
  const {data: forecast, error: forecastError} = useApi<BankAlerts>("/bank-alerts", {refreshInterval: 60_000});
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const threshold = forecast?.settings.buffer ?? 500;
  const all = data?.items ?? [];
  const bank = all.filter((a) => a.kind === "cash").sort((a, b) => a.balance - b.balance);
  const cards = all.filter((a) => a.kind === "credit").sort((a, b) => (a.next_due_date ?? "9999").localeCompare(b.next_due_date ?? "9999") || b.balance - a.balance);
  const patch = async (body: {buffer?: number; lead_business_days?: number; card?: CardFunding}) => {
    setSaving(true);
    try { await send("PATCH", "/bank-alerts/settings", body); }
    finally { setSaving(false); }
  };
  const cardConfig = (a: Account): CardFunding => forecast?.settings.cards.find(c => c.card_id === a.account_id) ?? {
    card_id: a.account_id, funding_account_id: null, basis: "statement", handled_date: null,
  };
  return <Section title="Bank accounts & cards" action={<More href="/accounts">All accounts</More>} className="fd-accounts">
    <div className="fd-account-top">
      <Note>Recorded balances. Pending charges may be missing.</Note>
      <button type="button" className="fd-more" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "Hide alert settings" : "Alert settings"} <span aria-hidden>{expanded ? "−" : "+"}</span></button>
    </div>
    <div className="fd-alert-panel" id="payment-watch">
      <div className="fd-account-title"><h3>Payment watch</h3>{forecast && <small>Through {formatShort(forecast.through)}</small>}</div>
      {forecastError ? <Note>Could not refresh alerts. Do not rely on the last forecast.</Note> : !forecast ? <Note>Checking upcoming payments…</Note> :
        forecast.alerts.length ? <ul aria-live="polite">{forecast.alerts.map(a => <AlertRow key={a.id} alert={a} today={forecast.today}/>)}</ul> :
        <Note>No known payment or balance warnings in this window.</Note>}
      <Note>Forecast excludes expected deposits, untracked payments and pending transfers. Card due dates are estimated from the stored due day. Statement and minimum amounts are the recorded values, not a live issuer statement. Verify paid status. Weekday lead time excludes weekends, not bank holidays.</Note>
      {expanded && forecast && <>
        <div className="fd-alert-controls">
          <label className="fd-buffer">Checking buffer <select disabled={saving} value={threshold} onChange={e=>void patch({buffer:Number(e.target.value)})}>{[...new Set([0,250,500,1000,2000,threshold])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{money0(n)}</option>)}</select></label>
          <label className="fd-buffer">Alert lead <select disabled={saving} value={forecast.settings.lead_business_days} onChange={e=>void patch({lead_business_days:Number(e.target.value)})}>{[...new Set([3,5,7,10,14,forecast.settings.lead_business_days])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n} business days</option>)}</select></label>
        </div>
        {cards.length > 0 && <><Note>Choose the bank that pays each card; use either the statement or minimum payment amount. If already tracked as a recurring bill, select that instead to avoid double counting.</Note>
          {cards.map(a => {
            const c = cardConfig(a);
            return <div className="fd-card-config" key={a.account_id}>
              <b>{a.name}</b>
              <label className="fd-buffer">Pays from <select disabled={saving || c.basis==="recurring"} value={c.funding_account_id ?? ""} onChange={e=>void patch({card:{...c,funding_account_id:e.target.value || null}})}><option value="">Unassigned</option>{bank.map(b=><option key={b.account_id} value={b.account_id}>{b.name}</option>)}</select></label>
              <label className="fd-buffer">Amount <select disabled={saving} value={c.basis} onChange={e=>void patch({card:{...c,basis:e.target.value as CardFunding["basis"]}})}><option value="statement">Statement</option><option value="minimum">Minimum</option><option value="recurring">Tracked in recurring</option></select></label>
              {a.next_due_date && <label className="fd-buffer"><input type="checkbox" disabled={saving || c.basis==="recurring"} checked={c.handled_date===a.next_due_date} onChange={e=>void patch({card:{...c,handled_date:e.target.checked?a.next_due_date:null}})}/> {formatShort(a.next_due_date)} payment handled</label>}
            </div>;
          })}
        </>}
      </>}
    </div>
    {!data ? <Note>{error ? "Could not load account balances." : "Loading account balances…"}</Note> : <div className="fd-account-columns">
      <div>{(["Checking", "Savings", "Other cash"] as const).map((group) => {
        const accounts = bank.filter((a) => bankKind(a) === group);
        if (!accounts.length && group !== "Checking") return null;
        return <div key={group} className="fd-account-group"><h3>{group}</h3>
          {accounts.length === 0 ? <Note>No checking accounts classified.</Note> : <ul>{accounts.map((a) => {
            const known = a.balance_date !== null, low = known && group === "Checking" && a.balance < threshold, negative = known && a.balance < 0;
            const dateDiff = a.balance_date !== null ? diffDays(a.balance_date, today) : null;
            return <li key={a.account_id}><Link href={accountHref(a.account_id)} className="fd-account-row">
              <div className="fd-account-label"><b>{a.name}</b><small>{[a.institution, a.last4 && `••${a.last4}`].filter(Boolean).join(" · ")}</small><small>{known ? `As of ${formatShort(a.balance_date!)}${dateDiff === null || dateDiff === 0 ? "" : dateDiff > 0 ? " · not today" : " · date ahead of today"}` : "No balance recorded"}</small></div>
              <div className="fd-account-value"><b className={negative ? "fd-negative" : low ? "fd-warning" : ""}>{known ? money(a.balance) : "—"}</b>{negative ? <small className="fd-negative">Negative balance</small> : low ? <small className="fd-warning">Below buffer</small> : null}</div>
            </Link></li>;
          })}</ul>}
        </div>;
      })}</div>
      <div className="fd-account-group"><div className="fd-account-title"><h3>Credit cards</h3><More href="/cards">Benefits</More></div>
        {cards.length === 0 ? <Note>No credit cards recorded.</Note> : <ul>{cards.map((a) => {
          const c = cardConfig(a);
          const dueDays = a.next_due_date ? diffDays(today, a.next_due_date) : null;
          const handled = !!a.next_due_date && c.handled_date===a.next_due_date;
          return <li key={a.account_id}><Link href={accountHref(a.account_id)} className="fd-account-row">
            <div className="fd-account-label"><b>{a.name}</b><small>{[a.institution, a.last4 && `••${a.last4}`].filter(Boolean).join(" · ")}</small><small className={!handled && dueDays !== null && dueDays <= 7 ? "fd-warning" : ""}>{a.next_due_date ? `Estimated due ${formatShort(a.next_due_date)}${handled ? " · handled" : ""}` : "No due day set"}{a.minimum_payment != null && ` · recorded min. ${money(a.minimum_payment)}`}</small>{c.funding_account_id && <small>Pays from {bank.find(b=>b.account_id===c.funding_account_id)?.name ?? "unknown account"}</small>}</div>
            <div className="fd-account-value"><b>{a.balance_date ? money(a.balance) : "—"}</b><small>{a.balance_date ? `Owed · ${formatShort(a.balance_date)}` : "No balance recorded"}</small>{a.statement_balance != null && <small>Recorded statement {money(a.statement_balance)}</small>}{a.credit_limit != null && a.balance_date && <small>Unused limit {money(Math.max(0, a.credit_limit - a.balance))}</small>}</div>
          </Link></li>;
        })}</ul>}
      </div>
    </div>}
  </Section>;
}

function Portfolio({ summary }: {summary: Overview["investments"]}) {
  const {data, error} = useApi<{items: Holding[]}>("/holdings");
  const [basis, setBasis] = useState<DriverBasis>("unrealized");
  const rows = investmentDrivers(data?.items ?? [], basis).slice(0, 6);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.amount)));
  const costCoverage = data?.items.filter((h) => h.cost_basis != null).length ?? 0;
  return <Section title="Investments" action={<More href="/investments">Portfolio</More>} className="fd-portfolio">
    <div className="fd-flow-metrics">
      <div><span>Portfolio value</span><strong>{money0(summary.total_value)}</strong></div>
      <div><span>30-day balance change</span><strong className={tone(summary.change_30d)}>{signed0(summary.change_30d)}</strong><small>Deposits included</small></div>
      <div><span>Unrealized gain</span><strong className={tone(summary.unrealized_gain)}>{data && costCoverage > 0 ? signed0(summary.unrealized_gain) : "—"}</strong><small>{data && costCoverage > 0 ? signedPercent(summary.unrealized_gain_pct) : "Cost basis needed"}</small></div>
    </div>
    <div className="fd-drivers-head"><h3>Top drivers</h3><div className="fd-switch" role="group" aria-label="Investment driver basis">
      <button type="button" aria-pressed={basis === "unrealized"} onClick={() => setBasis("unrealized")}>Unrealized P&L</button>
      <button type="button" aria-pressed={basis === "snapshot"} onClick={() => setBasis("snapshot")}>Snapshot change</button>
    </div></div>
    {!data ? <Note>{error ? "Could not load positions." : "Loading positions…"}</Note> : rows.length === 0 ? <Note>{basis === "unrealized" ? "No cost-basis data for holding gains yet." : "No comparable position snapshots yet."}</Note> : <>
      <div className="fd-driver-list">{rows.map((r) => <div className="fd-driver" key={r.key}>
        <div><b>{r.asset}</b><small>{r.detail}</small></div>
        <div className="fd-driver-track"><div className="fd-driver-zero" /><i className={r.amount >= 0 ? "gain" : "loss"} style={{width: `${Math.abs(r.amount) / max * 50}%`}} /></div>
        <div className="fd-driver-number"><b className={tone(r.amount)}>{signed0(r.amount)}</b><small>{r.pct !== null ? signedPercent(r.pct) : " "}</small></div>
      </div>)}</div>
      <Note>{basis === "unrealized" ? `Ranked by absolute unrealized gain/loss; ${costCoverage} of ${data.items.length} positions have cost basis. Not realized or time-period return.` : "Changes since each account's previous snapshot, including purchases, sales and transfers; not investment return."}</Note>
    </>}
  </Section>;
}

export function FlightDeck({ data, range, onRange }: { data: Overview; range: Range; onRange: (range: Range) => void }) {
  const { data: recent, error: recentError } = useApi<Awaited<ReturnType<typeof listTransactions>>>("/transactions?limit=5");
  const {data: watch} = useApi<BankAlerts>("/bank-alerts", {refreshInterval: 60_000});
  const urgent = watch?.alerts.filter(a=>a.severity==="urgent").length ?? 0;
  const warnings = watch?.alerts.filter(a=>a.severity==="warning").length ?? 0;
  const [open, setOpen] = useState<string | null>(null);
  const [transactionView, setTransactionView] = useState<"recent" | "review">("recent");
  return <div className="flight-deck">
    <div className="fd-topline"><span>TIDEWATER <i /> FLIGHT DECK</span><span>{formatFull(data.as_of)} · USD</span></div>
    {(urgent > 0 || warnings > 0) && <a href="#payment-watch" className="fd-watch-strip"><span className={urgent ? "fd-negative" : "fd-warning"}>Payment watch</span><span>{[urgent && `${urgent} projected shortfall${urgent===1?"":"s"}`,warnings && `${warnings} warning${warnings===1?"":"s"}`].filter(Boolean).join(" · ")}</span><span aria-hidden>↓</span></a>}
    <div className="fd-grid">
      <NetWorth data={data.net_worth} range={range} onRange={onRange}/>
      <CashFlow data={data.cash_flow} date={data.as_of}/>
      <BankAccounts today={data.as_of}/>
      <Portfolio summary={data.investments}/>
      <Section title="Transactions" className="fd-transactions" action={<More href={transactionView === "review" ? "/transactions?reviewed=false" : "/transactions"}>All</More>}>
        <div className="fd-switch fd-transaction-switch" role="group" aria-label="Transaction list">
          <button type="button" aria-pressed={transactionView === "recent"} onClick={() => setTransactionView("recent")}>Recent</button>
          <button type="button" aria-pressed={transactionView === "review"} onClick={() => setTransactionView("review")}>Needs review ({data.review.total})</button>
        </div>
        {transactionView === "recent" ? (
          !recent ? <Note>{recentError ? "Could not load recent transactions." : "Loading transactions…"}</Note> : recent.items.length ? <ul className="fd-transaction-list">{recent.items.map((t) => <TransactionRow key={t.transaction_id} t={t} showDate onOpen={setOpen}/>)}</ul> : <Note>No recent transactions.</Note>
        ) : (
          data.review.total ? <ul className="fd-transaction-list">{data.review.items.map((t) => <TransactionRow key={t.transaction_id} t={t} showDate onOpen={setOpen}/>)}</ul> : <Note>You&apos;re all caught up.</Note>
        )}
      </Section>
      <Section title="Coming up" action={<More href="/recurring">Recurring</More>}>
        {data.upcoming.length ? <ul className="fd-event-list">{data.upcoming.map((u) => <li key={u.recurring_id+u.date}><time>{formatShort(u.date)}</time><span>{u.name}</span><b>{money(u.amount)}</b></li>)}</ul> : <Note>Nothing due in the next three weeks.</Note>}
      </Section>
      <Section title="Credits to use" action={<More href="/cards">Cards</More>}>
        {data.credits.length ? <ul className="fd-event-list">{data.credits.map((c) => <li key={c.credit_id}><time className={c.days_left <= 14 ? "fd-warning" : ""}>{c.days_left === 0 ? "Today" : `${c.days_left}d`}</time><span>{c.name}</span><b>{money(c.remaining)}</b></li>)}</ul> : <Note>No available credits recorded.</Note>}
      </Section>
    </div>
    <div className="fd-footer">Recorded data · verify balances before initiating payments.</div>
    <TransactionModal id={open} onClose={() => setOpen(null)} />
  </div>;
}
