"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { CategoryIcon } from "@/components/icons";
import { AccountSelect, CategoryField } from "@/components/pickers";
import { Badge, Button, Card, CardHead, cn, DeleteButton, Empty, Field, FormFooter, Input, Loading, Modal, PageHead, Segmented, Select, Stat, Textarea } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { diffDays, formatShort, formatWeekday } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import { groupBy } from "@/lib/group";
import { useStored, useToday } from "@/lib/hooks";
import type { Opportunity } from "@/server/opportunities";
import type { getRecurring, RecurringItem, RecurringSuggestion, Upcoming } from "@/server/recurring";
import type { Reimbursement } from "@/server/reimbursements";

const CADENCE: Record<RecurringItem["cadence"], string> = {
  weekly: "Weekly", biweekly: "Every 2 weeks", monthly: "Monthly", quarterly: "Quarterly", semiannual: "Twice a year", annual: "Yearly",
};
const TYPES: [RecurringItem["item_type"], string][] = [["bill", "Bills"], ["subscription", "Subscriptions"], ["income", "Income"]];
type Draft = Partial<RecurringItem>;

export default function RecurringPage() {
  const { data, error, mutate } = useApi<Awaited<ReturnType<typeof getRecurring>>>("/recurring");
  const { data: upcoming } = useApi<{ items: Upcoming[] }>("/recurring/upcoming?days=30");
  const { data: found } = useApi<{ items: RecurringSuggestion[] }>("/recurring/suggestions");
  const { data: month } = useApi<{
    paid: { recurring_id: string; name: string; amount: number | null; date: string | null }[];
    due: { recurring_id: string; name: string; amount: number; date: string }[];
    price_changes: { recurring_id: string; name: string; previous: number | null; current: number | null; change: number }[];
  }>("/recurring/month");
  const { data: reimbursements, mutate: mutateReimbursements } = useApi<{
    items: Reimbursement[];
    totals: { due: number; submitted: number; reimbursed: number; written_off: number };
  }>("/reimbursements");
  const { data: opportunities, mutate: mutateOpportunities } = useApi<{
    items: Opportunity[];
    totals: { monthly: number; annual: number; open: number };
  }>("/opportunities?status=open");
  const [show, setShow] = useStored<"active" | "stopped" | "all">("recurring-shown", "active");
  const [draft, setDraft] = useState<Draft | null>(null);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const t = data.totals;
  const items = data.items.filter((i) => i.state !== "ignored" && (show === "all" || i.state === show));
  return (
    <>
      <PageHead title="Recurring">
        <Segmented label="Shown" value={show} onChange={setShow} options={[{ value: "active", label: "Active" }, { value: "stopped", label: "Stopped" }, { value: "all", label: "All" }]} />
        <Button tone="accent" onClick={() => setDraft({})}><Plus className="size-4" /> Add</Button>
      </PageHead>
      <Card>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Going out each month" value={money0(t.monthly)} />
          <Stat label="Over a year" value={money0(t.annual)} />
          <Stat label="Subscriptions a month" value={money0(t.subscriptions_monthly)} hint={<span className="text-muted">{money0(t.subscriptions_annual)} a year</span>} />
          <Stat label="Income a month" value={money0(t.income_monthly)} tone="good" />
        </dl>
      </Card>
      {reimbursements && <ReimbursementsPanel data={reimbursements} onChange={() => { void mutateReimbursements(); void mutateOpportunities(); }} />}
      {opportunities && <SaveMoneyPanel data={opportunities} onChange={() => void mutateOpportunities()} />}
      {month && (month.paid.length > 0 || month.due.length > 0 || month.price_changes.length > 0) && (
        <Card className="mt-4">
          <CardHead title="This month" sub={`${money0(month.paid.reduce((s, i) => s + (i.amount ?? 0), 0))} paid, ${money0(month.due.reduce((s, i) => s + i.amount, 0))} still due`} />
          <div className="grid gap-4 sm:grid-cols-2">
            <MonthList title="Paid" items={month.paid.map((i) => ({ ...i, amount: i.amount ?? 0 }))} />
            <MonthList title="Still due" items={month.due} />
          </div>
          {month.price_changes.length > 0 && (
            <ul className="mt-3 border-t pt-3 text-sm">
              {month.price_changes.map((c) => (
                <li key={c.recurring_id} className="flex justify-between gap-3 py-1">
                  <span className="truncate">{c.name}</span>
                  <span className={c.change > 0 ? "text-warn" : "text-good"}>{money(c.previous)} → {money(c.current)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {found && found.items.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Looks recurring" sub="Steady charges you aren't tracking yet" />
          <ul className="-mb-2">
            {found.items.map((s) => (
              <li key={`${s.name}|${s.account_id}`} className="flex items-center gap-3 border-t py-2.5 text-sm">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{s.name}</span><span className="text-[13px] text-muted">{CADENCE[s.cadence]}, seen {s.occurrences} times</span></span>
                <span className="font-medium">{money(s.amount)}</span>
                <Button size="sm" onClick={() => setDraft(s)}>Track it</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-5">
        <div className="min-w-0 space-y-4 lg:col-span-3">
          {items.length === 0 && <Card><Empty title="Nothing here yet" action={<Button onClick={() => setDraft({})}>Add a bill</Button>}>No {show === "all" ? "" : show} recurring series in this view.</Empty></Card>}
          {TYPES.map(([type, label]) => {
            const list = items.filter((i) => i.item_type === type);
            if (list.length === 0) return null;
            return (
              <Card key={type}>
                <CardHead title={label} action={<span className="text-sm text-muted">{money0(list.filter((i) => i.status === "active").reduce((s, i) => s + i.monthly_amount, 0))} a month</span>} />
                <ul className="-mb-2">
                  {list.map((i) => <Item key={i.recurring_id} item={i} onEdit={() => setDraft(i)} onChange={() => void mutate()} />)}
                </ul>
              </Card>
            );
          })}
        </div>
        <Card className="min-w-0 lg:sticky lg:top-6 lg:col-span-2">
          <CardHead title="Next 30 days" sub={upcoming && <>{money0(upcoming.items.filter((u) => u.item_type !== "income").reduce((s, u) => s + u.amount, 0))} going out</>} />
          <Timeline items={upcoming?.items ?? []} />
        </Card>
      </div>
      <Modal open={draft !== null} onClose={() => setDraft(null)} title={draft?.recurring_id ? "Edit recurring" : "Track something recurring"}>
        {draft && <RecurringForm draft={draft} onClose={() => setDraft(null)} />}
      </Modal>
    </>
  );
}

function ReimbursementsPanel({ data, onChange }: {
  data: { items: Reimbursement[]; totals: { due: number; submitted: number; reimbursed: number } };
  onChange: () => void;
}) {
  const open = data.items.filter((i) => i.status === "due" || i.status === "submitted");
  const history = data.items.filter((i) => i.status === "reimbursed").slice(0, 8);
  return (
    <Card className="mt-4">
      <CardHead title="Reimbursements" sub={`${money(data.totals.due)} due, ${money(data.totals.submitted)} submitted and unpaid`} />
      {open.length === 0 ? <p className="text-sm text-muted">Nothing waiting to be reimbursed.</p> : (
        <ul className="-mb-2">
          {open.map((i) => (
            <li key={i.reimbursement_id} className="flex flex-wrap items-center gap-2 border-t py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{i.series_name}</span>
                <span className="text-[13px] text-muted">{formatShort(i.txn_date)} · {i.status === "due" ? "Due" : "Submitted"}{i.reimburser ? ` · ${i.reimburser}` : ""}</span>
              </span>
              <span className="font-medium">{money(i.amount)}</span>
              {i.status === "due" && <Button size="sm" onClick={() => void send("PATCH", `/reimbursements/${i.reimbursement_id}`, { status: "submitted" }, "Marked submitted").then(onChange)}>Mark submitted</Button>}
              <Button size="sm" onClick={() => void send("PATCH", `/reimbursements/${i.reimbursement_id}`, { status: "reimbursed" }, "Marked reimbursed").then(onChange)}>Mark reimbursed</Button>
            </li>
          ))}
        </ul>
      )}
      {history.length > 0 && (
        <div className="mt-3 border-t pt-3">
          <p className="mb-1 text-[13px] font-medium text-muted">Reimbursed</p>
          <ul className="space-y-1 text-sm">
            {history.map((i) => (
              <li key={i.reimbursement_id} className="flex justify-between gap-3">
                <span className="truncate">{i.series_name}{i.reimbursed_at ? <span className="text-muted"> · {formatShort(i.reimbursed_at)}</span> : null}</span>
                <span className="font-medium">{money(i.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function SaveMoneyPanel({ data, onChange }: {
  data: { items: Opportunity[]; totals: { monthly: number; annual: number } };
  onChange: () => void;
}) {
  return (
    <Card className="mt-4">
      <CardHead title="Save money" sub={`${money0(data.totals.monthly)} a month, ${money0(data.totals.annual)} a year`} />
      {data.items.length === 0 ? <p className="text-sm text-muted">No open savings opportunities.</p> : (
        <ul className="-mb-2">
          {data.items.map((i) => (
            <li key={i.opportunity_id} className="flex flex-wrap items-center gap-2 border-t py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{i.title}</span>
                {i.detail && <span className="text-[13px] text-muted">{i.detail}</span>}
              </span>
              <span className="font-medium">{money(i.est_monthly_savings)}/mo</span>
              <Button size="sm" onClick={() => void send("PATCH", `/opportunities/${i.opportunity_id}`, { status: "done" }, "Marked done").then(onChange)}>Done</Button>
              <Button size="sm" onClick={() => void send("PATCH", `/opportunities/${i.opportunity_id}`, { status: "dismissed" }, "Dismissed").then(onChange)}>Dismiss</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function MonthList({ title, items }: { title: string; items: { recurring_id: string; name: string; amount: number; date: string | null }[] }) {
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-muted">{title}</p>
      {items.length === 0 ? <p className="text-sm text-muted">None</p> : (
        <ul className="space-y-1 text-sm">
          {items.map((i) => (
            <li key={i.recurring_id} className="flex justify-between gap-3">
              <span className="truncate">{i.name}{i.date ? <span className="text-muted"> · {formatShort(i.date)}</span> : null}</span>
              <span className="font-medium">{money(i.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Item({ item: i, onEdit, onChange }: { item: RecurringItem; onEdit: () => void; onChange: () => void }) {
  const changed = i.last_paid_amount !== null && i.previous_amount !== null && i.item_type === "subscription" && i.last_paid_amount > i.previous_amount;
  return (
    <li className="border-t">
      <button type="button" onClick={onEdit} aria-label={`Edit ${i.name}`} className={cn("-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-raised/60", i.status !== "active" && "text-muted")}>
        <CategoryIcon icon={i.icon} color={i.color} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium">
            <span className="truncate">{i.name}</span>
            {i.state === "stopped" && <Badge>Stopped</Badge>}
            {i.reimbursable && <Badge tone="accent">Reimbursable</Badge>}
            {i.unused && <Badge tone="warn">Unused</Badge>}
            {i.is_new && <Badge tone="accent">New</Badge>}
            {(changed || i.price_changed) && <Badge tone="warn">{money(i.previous_amount)} → {money(i.last_paid_amount)}</Badge>}
          </span>
          <span className="block truncate text-[13px] text-muted">
            {[
              i.last_paid_date ? `Last ${formatShort(i.last_paid_date)} · ${money(i.last_paid_amount ?? i.amount)}` : null,
              i.state === "active" && i.next_due_date ? `Next ${formatShort(i.next_due_date)} · ${money(i.amount)}` : null,
              i.times_seen ? `${i.times_seen} times` : null,
              i.account_name,
            ].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="text-right text-sm">
          <span className={cn("block font-medium", i.item_type === "income" && "text-good")}>{i.item_type === "income" && "+"}{money(i.amount)}</span>
          <span className="block text-[13px] text-muted">{CADENCE[i.cadence]}{i.cadence !== "annual" && `, ${money0(i.annual_amount)}/yr`}</span>
        </span>
      </button>
      <div className="flex justify-end gap-2 pb-2">
        <Button size="sm" onClick={() => void send("PATCH", `/recurrings/${i.recurring_id}`, { action: "track" }, "Tracking").then(onChange)}>Track</Button>
        <Button size="sm" onClick={() => void send("PATCH", `/recurrings/${i.recurring_id}`, { action: "ignore" }, "Ignored").then(onChange)}>Ignore</Button>
        <Button size="sm" onClick={() => void send("PATCH", `/recurrings/${i.recurring_id}`, { unused: !i.unused }, i.unused ? "Marked used" : "Marked unused").then(onChange)}>{i.unused ? "Mark used" : "Mark unused"}</Button>
      </div>
    </li>
  );
}

function Timeline({ items }: { items: Upcoming[] }) {
  const today = useToday();
  if (!today) return null;
  if (items.length === 0) return <p className="text-sm text-muted">Nothing due.</p>;
  return (
    <ol className="relative space-y-4 before:absolute before:inset-y-2 before:left-[5px] before:w-px before:bg-line">
      {[...groupBy(items, (u) => u.date)].map(([date, list]) => {
        const days = diffDays(today, date);
        return (
          <li key={date} className="relative pl-6">
            <span className={cn("absolute left-0 top-1 size-[11px] rounded-full border-2 border-surface bg-muted", days <= 3 && "bg-accent")} />
            <p className="text-[13px] text-muted">{days === 0 ? "Today" : days === 1 ? "Tomorrow" : formatWeekday(date)}</p>
            <ul className="mt-1 space-y-1">
              {list.map((u) => (
                <li key={u.recurring_id} className="flex justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{u.name}</span>
                  <span className={cn("font-medium", u.item_type === "income" && "text-good")}>{u.item_type === "income" && "+"}{money(u.amount)}</span>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

function Payments({ id }: { id: string }) {
  const { data } = useApi<{ payments: { transaction_id: string; txn_date: string; merchant: string; amount: number }[] }>(`/recurring/${encodeURIComponent(id)}`);
  if (!data) return null;
  if (data.payments.length === 0) return <p className="text-sm text-muted">No matched payments yet.</p>;
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-muted">Matched payments</p>
      <ul className="rounded-lg border">
        {data.payments.map((p) => (
          <li key={p.transaction_id} className="flex justify-between gap-3 border-b px-3 py-2 text-sm last:border-0">
            <span className="min-w-0 truncate">{formatShort(p.txn_date)} · {p.merchant}</span>
            <span className="font-medium">{money(Math.abs(p.amount))}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RecurringForm({ draft: d, onClose }: { draft: Draft; onClose: () => void }) {
  const today = useToday();
  const [form, setForm] = useState({
    name: d.name ?? "", item_type: d.item_type ?? ("bill" as RecurringItem["item_type"]), amount: d.amount?.toString() ?? "", cadence: d.cadence ?? ("monthly" as RecurringItem["cadence"]),
    next_due_date: d.next_due_date ?? "", account_id: d.account_id ?? "", category_id: d.category_id ?? null, merchant_match: d.merchant_match ?? "", status: d.status ?? ("active" as RecurringItem["status"]), notes: d.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const save = async () => {
    setBusy(true);
    const ok = await send(d.recurring_id ? "PATCH" : "POST", d.recurring_id ? `/recurring/${d.recurring_id}` : "/recurring", {
      ...form, name: form.name.trim(), amount: Number(form.amount), next_due_date: form.next_due_date || today,
      account_id: form.account_id || null, merchant_match: form.merchant_match.trim() || null, notes: form.notes || null,
    }, "Saved");
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Name"><Input required value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount"><Input required inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
        <Field label="Repeats"><Select value={form.cadence} onChange={(e) => set({ cadence: e.target.value as RecurringItem["cadence"] })}>{Object.entries(CADENCE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Next due"><Input type="date" value={form.next_due_date || today || ""} onChange={(e) => set({ next_due_date: e.target.value })} /></Field>
        <Field label="Type"><Select value={form.item_type} onChange={(e) => set({ item_type: e.target.value as RecurringItem["item_type"] })}><option value="bill">Bill</option><option value="subscription">Subscription</option><option value="income">Income</option></Select></Field>
        <Field label="Account"><AccountSelect none="Any account" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
        <Field label="Status"><Select value={form.status} onChange={(e) => set({ status: e.target.value as RecurringItem["status"] })}><option value="active">Active</option><option value="paused">Paused</option><option value="canceled">Canceled</option></Select></Field>
      </div>
      <div><p className="mb-1 text-[13px] font-medium text-muted">Category</p><CategoryField value={form.category_id} onChange={(category_id) => set({ category_id })} /></div>
      <Field label="Matches transactions containing" hint="Matching payments are linked, and move the due date along."><Input value={form.merchant_match} placeholder={form.name || "Same as the name"} onChange={(e) => set({ merchant_match: e.target.value })} /></Field>
      <Field label="Notes"><Textarea className="min-h-16" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      {d.recurring_id && <Payments id={d.recurring_id} />}
      <FormFooter onClose={onClose} busy={busy} disabled={!form.name.trim() || form.amount === "" || Number.isNaN(Number(form.amount))}>
        {d.recurring_id && <DeleteButton label="Stop tracking" onDelete={async () => { onClose(); await send("DELETE", `/recurring/${d.recurring_id}`, undefined, "No longer tracked"); }} />}
      </FormFooter>
    </form>
  );
}
