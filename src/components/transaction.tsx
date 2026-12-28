"use client";

import { Check, Clock, EyeOff, Repeat, Split as SplitIcon, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { qs, send, useApi } from "@/lib/api";
import { formatFull, formatShort } from "@/lib/dates";
import { money, signed } from "@/lib/format";
import { useCategories, useToday } from "@/lib/hooks";
import type { RecurringItem } from "@/server/recurring";
import type { Transaction } from "@/server/transactions";
import { CategoryIcon } from "./icons";
import { AccountSelect, CategoryField, CategoryMenu, TagInput } from "./pickers";
import { Badge, Button, cn, Field, IconButton, Input, Loading, Modal, Select, Switch, Textarea } from "./ui";

export const patchTransaction = (id: string, changes: object, done?: string) =>
  send("PATCH", `/transactions/${encodeURIComponent(id)}`, changes, done);

/** Money in is green and signed; money out is plain, since most rows are spending. */
export function Amount({ value, className }: { value: number; className?: string }) {
  return <span className={cn("whitespace-nowrap", value > 0 && "text-good", className)}>{value > 0 ? signed(value) : money(-value)}</span>;
}

export function TransactionRow({ t, onOpen, showAccount = true, showDate }: { t: Transaction; onOpen: (id: string) => void; showAccount?: boolean; showDate?: boolean }) {
  const category = useCategories().find((c) => c.category_id === t.category_id);
  return (
    <li className="flex items-center gap-3 border-b px-4 py-2.5 last:border-0 hover:bg-raised/50">
      <CategoryMenu value={t.category_id} onPick={(category_id) => patchTransaction(t.transaction_id, { category_id })}>
        <button type="button" aria-label={`Category: ${category?.name ?? "Uncategorized"}. Change it`} className="rounded-full">
          <CategoryIcon icon={category?.icon} color={category?.color} />
        </button>
      </CategoryMenu>
      <button type="button" onClick={() => onOpen(t.transaction_id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-sm font-medium", t.excluded && "text-muted")}>{t.merchant}</span>
          <span className="mt-0.5 flex items-center gap-1.5 truncate text-[13px] text-muted">
            <span className="truncate">
              {showDate && `${formatShort(t.txn_date)}, `}
              {t.splits.length > 0 ? `Split ${t.splits.length} ways` : (t.category_name ?? "Uncategorized")}
              {showAccount && t.account_name && `, ${t.account_name}`}
            </span>
            {t.status === "pending" && <Clock className="size-3.5 shrink-0" aria-label="Pending" />}
            {t.recurring_id && <Repeat className="size-3.5 shrink-0" aria-label="Recurring" />}
            {t.splits.length > 0 && <SplitIcon className="size-3.5 shrink-0" aria-hidden />}
            {t.excluded && <EyeOff className="size-3.5 shrink-0" aria-label="Excluded from budget" />}
          </span>
        </span>
        {t.tags.length > 0 && <span className="hidden gap-1 lg:flex">{t.tags.slice(0, 2).map((x) => <Badge key={x}>{x}</Badge>)}</span>}
        <Amount value={t.amount} className={cn("text-sm font-medium", t.excluded && "text-muted line-through")} />
      </button>
      <ReviewButton t={t} />
    </li>
  );
}

export function ReviewButton({ t }: { t: Transaction }) {
  return (
    <button
      type="button"
      aria-pressed={t.reviewed}
      aria-label={t.reviewed ? `${t.merchant}: reviewed. Mark as needing review` : `Mark ${t.merchant} reviewed`}
      title={t.reviewed ? "Reviewed" : "Mark reviewed"}
      onClick={() => patchTransaction(t.transaction_id, { reviewed: !t.reviewed })}
      className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border transition-colors", t.reviewed ? "border-transparent text-muted/60 hover:text-text" : "border-accent text-accent hover:bg-accent hover:text-on-accent")}
    >
      <Check className="size-3.5" />
    </button>
  );
}

/** The full editor for one transaction. */
export function TransactionModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data: t, error, mutate } = useApi<Transaction>(id ? `/transactions/${encodeURIComponent(id)}` : null, { keepPreviousData: false });
  return (
    <Modal open={id !== null} onClose={onClose} title={t?.merchant ?? "Transaction"} description={t && `${formatFull(t.txn_date)}, ${t.account_name ?? t.account_id}`}>
      {t ? <Editor key={t.transaction_id} t={t} onClose={onClose} /> : <Loading error={error} retry={() => mutate()} rows={1} />}
    </Modal>
  );
}

function Editor({ t, onClose }: { t: Transaction; onClose: () => void }) {
  const [name, setName] = useState(t.merchant);
  const [notes, setNotes] = useState(t.notes ?? "");
  const [splitting, setSplitting] = useState(false);
  const [sure, setSure] = useState(false);
  const save = (changes: object) => patchTransaction(t.transaction_id, changes);
  const categories = useCategories();
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Amount value={t.amount} className="text-3xl font-semibold tracking-tight" />
        <div className="flex gap-1.5">
          {t.status === "pending" && <Badge tone="warn">Pending</Badge>}
          {t.recurring_id && <Badge tone="accent">Recurring</Badge>}
        </div>
      </div>
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== t.merchant && save({ merchant: name.trim() })} />
      </Field>
      <Field label="Date">
        <Input type="date" value={t.txn_date} onChange={(e) => e.target.value && e.target.value !== t.txn_date && save({ txn_date: e.target.value })} />
      </Field>
      {t.merchant_raw && <p className="-mt-2 break-words text-xs text-muted">Bank description: {t.merchant_raw}</p>}
      <RecurringPick t={t} />
      <Similar t={t} />

      {splitting ? (
        <SplitEditor t={t} onDone={() => setSplitting(false)} />
      ) : t.splits.length > 0 ? (
        <div>
          <p className="mb-1 text-[13px] font-medium text-muted">Split</p>
          <ul className="rounded-lg border">
            {t.splits.map((s) => {
              const c = categories.find((x) => x.category_id === s.category_id);
              return (
                <li key={s.split_id} className="flex items-center gap-2.5 border-b px-3 py-2 text-sm last:border-0">
                  <CategoryIcon icon={c?.icon} color={c?.color} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{c?.name ?? "Uncategorized"} {s.notes && <span className="text-muted">{s.notes}</span>}</span>
                  <Amount value={s.amount} />
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => setSplitting(true)}>Edit split</Button>
            <Button size="sm" tone="quiet" onClick={() => send("PUT", `/transactions/${encodeURIComponent(t.transaction_id)}/splits`, { splits: [] }, "Split removed")}>Remove split</Button>
          </div>
        </div>
      ) : (
        <div>
          <p className="mb-1 text-[13px] font-medium text-muted">Category</p>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1"><CategoryField value={t.category_id} onChange={(category_id) => save({ category_id })} /></div>
            <Button onClick={() => setSplitting(true)}><SplitIcon className="size-4" /> Split</Button>
          </div>
        </div>
      )}

      <div>
        <p className="mb-1 text-[13px] font-medium text-muted">Tags</p>
        <TagInput value={t.tags} onChange={(tags) => save({ tags })} />
      </div>
      <Field label="Notes">
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (t.notes ?? "") && save({ notes: notes || null })} />
      </Field>
      <div className="border-t pt-3">
        <Switch label="Reviewed" checked={t.reviewed} onChange={(reviewed) => save({ reviewed })} />
        <Switch label="Exclude from budget" hint="Leaves it out of budgets, spending and income." checked={t.excluded} onChange={(excluded) => save({ excluded })} />
      </div>
      <div className="flex items-center justify-between border-t pt-4">
        <Link href={`/rules${qs({ pattern: t.merchant, category: t.category_id })}`} onClick={onClose} className="text-sm font-medium text-accent hover:underline">
          Make a rule from this
        </Link>
        {sure ? (
          <span className="flex gap-2">
            <Button size="sm" tone="quiet" onClick={() => setSure(false)}>Keep</Button>
            <Button size="sm" tone="danger" onClick={async () => {
              onClose();
              await send("DELETE", `/transactions/${encodeURIComponent(t.transaction_id)}`, undefined, "Transaction deleted");
            }}>Delete it</Button>
          </span>
        ) : (
          <IconButton label="Delete transaction" onClick={() => setSure(true)}><Trash2 className="size-4.5" /></IconButton>
        )}
      </div>
    </div>
  );
}

function SplitEditor({ t, onDone }: { t: Transaction; onDone: () => void }) {
  const sign = t.amount < 0 ? -1 : 1;
  const total = Math.abs(t.amount);
  const [parts, setParts] = useState(() =>
    t.splits.length > 0
      ? t.splits.map((s) => ({ category_id: s.category_id, amount: String(Math.abs(s.amount)), notes: s.notes ?? "" }))
      : [{ category_id: t.category_id, amount: String(total), notes: "" }, { category_id: null as string | null, amount: "", notes: "" }],
  );
  const left = Math.round((total - parts.reduce((s, p) => s + (Number(p.amount) || 0), 0)) * 100) / 100;
  const edit = (i: number, change: Partial<(typeof parts)[number]>) => setParts(parts.map((p, n) => (n === i ? { ...p, ...change } : p)));
  return (
    <div className="space-y-2 rounded-xl border p-3">
      {parts.map((p, i) => (
        <div key={i} className="flex gap-2">
          <div className="min-w-0 flex-1"><CategoryField value={p.category_id} onChange={(category_id) => edit(i, { category_id })} label={`Part ${i + 1} category`} /></div>
          <Input aria-label={`Part ${i + 1} amount`} inputMode="decimal" className="w-24 text-right" value={p.amount} placeholder={left > 0 ? left.toFixed(2) : "0.00"}
            onChange={(e) => edit(i, { amount: e.target.value.replace(/[^\d.]/g, "") })}
            onFocus={() => p.amount === "" && left > 0 && edit(i, { amount: left.toFixed(2) })} />
          <Input aria-label={`Part ${i + 1} note`} className="w-28" value={p.notes} placeholder="Note" onChange={(e) => edit(i, { notes: e.target.value })} />
          {parts.length > 2 && <IconButton label={`Remove part ${i + 1}`} onClick={() => setParts(parts.filter((_, n) => n !== i))}><Trash2 className="size-4" /></IconButton>}
        </div>
      ))}
      <div className="flex items-center justify-between pt-1">
        <Button size="sm" tone="quiet" onClick={() => setParts([...parts, { category_id: null, amount: "", notes: "" }])}>Add a part</Button>
        <span className={cn("text-[13px]", left === 0 ? "text-muted" : "text-warn")}>{left === 0 ? "Adds up" : left > 0 ? `${money(left)} left to assign` : `${money(-left)} too much`}</span>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" tone="quiet" onClick={onDone}>Cancel</Button>
        <Button size="sm" tone="accent" disabled={left !== 0} onClick={async () => {
          const splits = parts.filter((p) => Number(p.amount) > 0).map((p) => ({ category_id: p.category_id, amount: sign * Number(p.amount), notes: p.notes || null }));
          if (await send("PUT", `/transactions/${encodeURIComponent(t.transaction_id)}/splits`, { splits }, "Split saved")) onDone();
        }}>Save split</Button>
      </div>
    </div>
  );
}

export function NewTransactionModal({ open, onClose, accountId = "" }: { open: boolean; onClose: () => void; accountId?: string }) {
  return (
    <Modal open={open} onClose={onClose} title="Add a transaction">
      <NewTransaction onClose={onClose} accountId={accountId} />
    </Modal>
  );
}

function NewTransaction({ onClose, accountId }: { onClose: () => void; accountId: string }) {
  const today = useToday();
  const [form, setForm] = useState({ merchant: "", amount: "", direction: "out", account_id: accountId, txn_date: "", category_id: null as string | null, notes: "" });
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const amount = Number(form.amount);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      const ok = await send("POST", "/transactions", {
        merchant: form.merchant.trim(), amount: form.direction === "out" ? -amount : amount, account_id: form.account_id,
        txn_date: form.txn_date || today, category_id: form.category_id, notes: form.notes || null,
      }, "Transaction added");
      setBusy(false);
      if (ok) onClose();
    }}>
      <Field label="Name"><Input required autoFocus value={form.merchant} onChange={(e) => set({ merchant: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount"><Input required inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, "") })} placeholder="0.00" /></Field>
        <Field label="Direction">
          <Select value={form.direction} onChange={(e) => set({ direction: e.target.value })}>
            <option value="out">Money out</option>
            <option value="in">Money in</option>
          </Select>
        </Field>
        <Field label="Account"><AccountSelect value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
        <Field label="Date"><Input type="date" value={form.txn_date || today || ""} onChange={(e) => set({ txn_date: e.target.value })} /></Field>
      </div>
      <div>
        <p className="mb-1 text-[13px] font-medium text-muted">Category</p>
        <CategoryField value={form.category_id} onChange={(category_id) => set({ category_id })} />
      </div>
      <Field label="Notes"><Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      <div className="flex justify-end gap-2 pt-2">
        <Button tone="quiet" onClick={onClose}>Cancel</Button>
        <Button type="submit" tone="accent" busy={busy} disabled={!form.account_id || !form.merchant.trim() || !(amount > 0)}>Add transaction</Button>
      </div>
    </form>
  );
}

function RecurringPick({ t }: { t: Transaction }) {
  const { data } = useApi<{ items: RecurringItem[] }>("/recurring");
  const items = data?.items.filter((i) => i.status === "active") ?? [];
  return (
    <Field label="Recurring">
      <Select aria-label="Recurring" value={t.recurring_id ?? ""} onChange={(e) => patchTransaction(t.transaction_id, { recurring_id: e.target.value || null })}>
        <option value="">Not recurring</option>
        {items.map((i) => <option key={i.recurring_id} value={i.recurring_id}>{i.name}</option>)}
      </Select>
    </Field>
  );
}

function Similar({ t }: { t: Transaction }) {
  const { data } = useApi<{ items: Transaction[]; total: number }>(`/transactions${qs({ search: t.merchant, limit: "30" })}`);
  const items = (data?.items ?? []).filter((x) => x.merchant === t.merchant && x.transaction_id !== t.transaction_id).slice(0, 5);
  const month = t.txn_date.slice(0, 7);
  const spent = (data?.items ?? []).filter((x) => x.merchant === t.merchant && x.txn_date.startsWith(month) && x.amount < 0).reduce((s, x) => s + -x.amount, 0);
  if (!data || items.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-muted">Similar · {money(spent)} this month</p>
      <ul className="rounded-lg border">
        {items.map((x) => (
          <li key={x.transaction_id} className="flex items-center justify-between gap-3 border-b px-3 py-2 text-sm last:border-0">
            <span className="text-muted">{formatShort(x.txn_date)}</span>
            <Amount value={x.amount} />
          </li>
        ))}
      </ul>
    </div>
  );
}
