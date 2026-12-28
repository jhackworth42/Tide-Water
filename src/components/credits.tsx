"use client";

import { useState } from "react";
import { send } from "@/lib/api";
import { addMonths, formatShort, monthStart } from "@/lib/dates";
import { money, money0, titleCase } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import type { CardCredit } from "@/server/credits";
import { AccountSelect } from "./pickers";
import { Badge, Button, DeleteButton, Field, FormFooter, Input, Modal, Progress, Select, Switch, Textarea } from "./ui";

const CADENCE: Record<CardCredit["cadence"], string> = {
  monthly: "Monthly", quarterly: "Quarterly", semiannual: "Twice a year", annual: "Yearly", one_time: "One time",
};
const CATEGORIES = ["airline", "hotel", "dining", "shopping", "travel", "rideshare", "streaming", "entertainment", "wellness", "other"];

const left = (c: CardCredit) => (c.days_left < 0 ? "Expired" : c.days_left === 0 ? "Ends today" : c.days_left === 1 ? "1 day left" : c.days_left <= 60 ? `${c.days_left} days left` : `Until ${formatShort(c.expires_on)}`);

const MONTHS: Partial<Record<CardCredit["cadence"], number>> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
/** Most cards reset credits by the calendar: the first of the month, quarter, half or year. */
const periodStart = (today: string, cadence: CardCredit["cadence"]) => {
  const months = MONTHS[cadence];
  return months ? addMonths(monthStart(today), -((Number(today.slice(5, 7)) - 1) % months)) : today;
};

export function CreditList({ items }: { items: CardCredit[] }) {
  const [using, setUsing] = useState<CardCredit | null>(null);
  const [editing, setEditing] = useState<CardCredit | null>(null);
  return (
    <>
      <ul className="-mb-2">
        {items.map((c) => (
          <li key={c.credit_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t py-3">
            <button type="button" onClick={() => setEditing(c)} className="min-w-0 flex-1 basis-56 text-left hover:underline">
              <span className="block truncate text-sm font-medium">{c.name}</span>
              <span className="block text-[13px] text-muted">{titleCase(c.category)}, {CADENCE[c.cadence].toLowerCase()}</span>
            </button>
            <div className="min-w-40 flex-1">
              <div className="mb-1 flex justify-between text-[13px]">
                <span className="text-muted">{money0(c.amount_used)} of {money0(c.amount_total)} used</span>
                {c.status === "available" && <span className="font-medium">{money0(c.remaining)} left</span>}
              </div>
              <Progress className="h-1.5" value={c.amount_total > 0 ? Math.min(1, c.amount_used / c.amount_total) : 0} label={`${c.name} used`} color={c.status === "used" ? "var(--good)" : undefined} />
            </div>
            <span className="flex w-full items-center justify-between gap-3 sm:w-52 sm:justify-end">
              {c.status === "used" ? <Badge tone="good">Used up</Badge> : <Badge tone={c.status === "expired" ? "plain" : c.days_left <= 14 ? "bad" : c.days_left <= 45 ? "warn" : "plain"}>{left(c)}</Badge>}
              {c.status !== "expired" && <Button size="sm" onClick={() => setUsing(c)}>Log use</Button>}
            </span>
          </li>
        ))}
      </ul>
      <Modal open={using !== null} onClose={() => setUsing(null)} title="Log use" description={using?.name}>
        {using && <UseForm credit={using} onClose={() => setUsing(null)} />}
      </Modal>
      <CreditModal open={editing !== null} credit={editing ?? undefined} onClose={() => setEditing(null)} />
    </>
  );
}

function UseForm({ credit: c, onClose }: { credit: CardCredit; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const save = async (used: number, done: string) => {
    if (await send("PATCH", `/card-credits/${c.credit_id}`, { amount_used: Math.round(used * 100) / 100 }, done)) onClose();
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(c.amount_used + Number(amount), `${money(Number(amount))} logged`); }}>
      <Field label="Amount just used" hint={`${money(c.remaining)} left this period`}>
        <Input autoFocus inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
      </Field>
      <FormFooter onClose={onClose} disabled={!(Number(amount) > 0)} save="Log it">
        <span className="flex gap-1">
          {c.remaining > 0 && <Button size="sm" onClick={() => save(c.amount_total, "Marked as used up")}>All of it</Button>}
          {c.amount_used > 0 && <Button size="sm" tone="quiet" onClick={() => save(0, "Reset to unused")}>Reset</Button>}
        </span>
      </FormFooter>
    </form>
  );
}

export function CreditModal({ open, credit, onClose }: { open: boolean; credit?: CardCredit; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title={credit ? "Edit credit" : "Add a card credit"}>
      <CreditForm credit={credit} onClose={onClose} />
    </Modal>
  );
}

function CreditForm({ credit: c, onClose }: { credit?: CardCredit; onClose: () => void }) {
  const today = useToday();
  const [form, setForm] = useState({
    account_id: c?.account_id ?? "", name: c?.name ?? "", category: c?.category ?? "travel", total: c?.amount_total.toString() ?? "", used: c?.amount_used.toString() ?? "0",
    cadence: c?.cadence ?? ("annual" as CardCredit["cadence"]), start: c?.period_start ?? "", end: c?.expires_on ?? "", renew: c?.auto_renew ?? true, notes: c?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const start = form.start || (today ? periodStart(today, form.cadence) : "");
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const save = async () => {
    setBusy(true);
    const ok = await send(c ? "PATCH" : "POST", c ? `/card-credits/${c.credit_id}` : "/card-credits", {
      account_id: form.account_id, name: form.name.trim(), category: form.category, amount_total: Number(form.total), amount_used: Number(form.used || 0),
      cadence: form.cadence, period_start: start || undefined, expires_on: form.end || undefined, auto_renew: form.renew, notes: form.notes || null,
    }, c ? "Credit saved" : "Credit added");
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Name"><Input required value={form.name} placeholder="Airline fee credit" onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="Card"><AccountSelect kinds={["credit"]} value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Worth each period"><Input required inputMode="decimal" value={form.total} onChange={(e) => set({ total: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
        <Field label="Used so far"><Input inputMode="decimal" value={form.used} onChange={(e) => set({ used: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
        <Field label="Kind">
          <Select value={form.category} onChange={(e) => set({ category: e.target.value })}>
            {[...new Set([...CATEGORIES, form.category])].map((x) => <option key={x} value={x}>{titleCase(x)}</option>)}
          </Select>
        </Field>
        <Field label="Resets">
          <Select value={form.cadence} onChange={(e) => set({ cadence: e.target.value as CardCredit["cadence"] })}>
            {Object.entries(CADENCE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Period starts"><Input type="date" value={start} onChange={(e) => set({ start: e.target.value })} /></Field>
        <Field label="Expires" hint={c ? undefined : "Worked out if left blank"}><Input type="date" value={form.end} onChange={(e) => set({ end: e.target.value })} /></Field>
      </div>
      {form.cadence !== "one_time" && <Switch label="Start fresh after it expires" checked={form.renew} onChange={(renew) => set({ renew })} />}
      <Field label="Notes"><Textarea className="min-h-16" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      <FormFooter onClose={onClose} busy={busy} disabled={!form.name.trim() || !form.account_id || !(Number(form.total) > 0)} save={c ? "Save" : "Add credit"}>
        {c && <DeleteButton label="Delete credit" onDelete={async () => { onClose(); await send("DELETE", `/card-credits/${c.credit_id}`, undefined, "Credit deleted"); }} />}
      </FormFooter>
    </form>
  );
}
