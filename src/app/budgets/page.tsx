"use client";

import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CategoryIcon } from "@/components/icons";
import { PaceSummary, type Budget } from "@/components/pace";
import { Button, Card, CardHead, cn, Empty, Field, FormFooter, IconButton, Input, Loading, Modal, PageHead, Progress, Select, Switch } from "@/components/ui";
import { qs, send, useApi } from "@/lib/api";
import { addMonths, formatMonth, monthEnd } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import { groupBy } from "@/lib/group";
import { useCategories, useQuery, useToday } from "@/lib/hooks";
import type { BudgetLine } from "@/server/budgets";

type Edit = { category_id: string; amount: string; rollover: boolean; exists: boolean };

export default function BudgetsPage() {
  const today = useToday();
  const [params, setQuery] = useQuery();
  const month = params.get("month") ?? today?.slice(0, 7);
  const { data, error, mutate } = useApi<Budget>(month ? `/budgets?month=${month}` : null);
  const { data: suggestions } = useApi<{ items: { category_id: string; name: string; suggested: number; icon: string; color: string }[] }>("/budgets/suggestions");
  const [edit, setEdit] = useState<Edit | null>(null);
  if (!data || !month) return <Loading error={error} retry={() => mutate()} />;

  const first = `${data.month}-01`;
  const go = (n: number) => setQuery({ month: addMonths(first, n).slice(0, 7) });
  const open = (l: BudgetLine, exists: boolean) =>
    setEdit({ category_id: l.category_id, amount: exists ? String(l.budget) : String(Math.ceil(l.spent)), rollover: l.rollover, exists });
  const fixed = data.budgeted.filter((l) => l.is_fixed);
  const flexible = data.budgeted.filter((l) => !l.is_fixed);

  return (
    <>
      <PageHead title="Budgets">
        <div className="flex items-center rounded-lg border bg-surface">
          <IconButton label="Previous month" onClick={() => go(-1)}><ChevronLeft className="size-4.5" /></IconButton>
          <span className="w-32 text-center text-sm font-medium" aria-live="polite">{formatMonth(first)}</span>
          <IconButton label="Next month" onClick={() => go(1)}><ChevronRight className="size-4.5" /></IconButton>
        </div>
        <Button tone="accent" onClick={() => setEdit({ category_id: "", amount: "", rollover: false, exists: false })}><Plus className="size-4" /> Add budget</Button>
      </PageHead>

      {data.budgeted.length === 0 ? (
        <Card>
          <Empty title="No budgets this month" action={<Button tone="accent" onClick={() => setEdit({ category_id: "", amount: "", rollover: false, exists: false })}>Add budget</Button>}>
            A budget carries forward each month until you change it.
          </Empty>
        </Card>
      ) : (
        <div className="space-y-4">
          <Card><PaceSummary budget={data} /></Card>
          <Lines title="Flexible" sub="Paced through the month" lines={flexible} data={data} onEdit={(l) => open(l, true)} />
          <Lines title="Fixed" sub="Bills that land on their own dates" lines={fixed} data={data} onEdit={(l) => open(l, true)} />
        </div>
      )}
      {suggestions && suggestions.items.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Suggested from recent spending" sub="Average of the last three months" />
          <ul className="-mb-2">
            {suggestions.items.slice(0, 8).map((s) => (
              <li key={s.category_id} className="flex items-center gap-3 border-t py-2.5 text-sm">
                <CategoryIcon icon={s.icon} color={s.color} size="sm" />
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="font-medium">{money0(s.suggested)}</span>
                <Button size="sm" onClick={() => setEdit({ category_id: s.category_id, amount: String(Math.ceil(s.suggested)), rollover: false, exists: false })}>Use</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data.unbudgeted.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Not budgeted" sub={`${money0(data.spent_unbudgeted)} spent in categories without a budget. It counts against your total.`} />
          <ul className="-mb-2">
            {data.unbudgeted.map((l) => (
              <li key={l.category_id} className="flex items-center gap-3 border-t py-2.5 text-sm">
                <CategoryIcon icon={l.icon} color={l.color} size="sm" />
                <Link href={txns(l, data)} className="min-w-0 flex-1 truncate hover:underline">{l.name}</Link>
                <span className="font-medium">{money(l.spent)}</span>
                {l.category_id !== "none" && <Button size="sm" onClick={() => open(l, false)}>Set budget</Button>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Modal open={edit !== null} onClose={() => setEdit(null)} title={edit?.exists ? "Edit budget" : "Add budget"} description={`From ${formatMonth(first)}`}>
        {edit && <BudgetForm key={edit.category_id} edit={edit} month={data.month} taken={data.budgeted.map((l) => l.category_id)} onClose={() => setEdit(null)} />}
      </Modal>
    </>
  );
}

const txns = (l: BudgetLine, b: Budget) =>
  `/transactions${qs({ category_id: l.category_id, from: `${b.month}-01`, to: monthEnd(`${b.month}-01`) })}`;

function Lines({ title, sub, lines, data, onEdit }: { title: string; sub: string; lines: BudgetLine[]; data: Budget; onEdit: (l: BudgetLine) => void }) {
  if (lines.length === 0) return null;
  const spent = lines.reduce((s, l) => s + l.spent, 0);
  const available = lines.reduce((s, l) => s + l.available, 0);
  const day = data.is_current && data.day ? data.day / data.days_in_month : undefined;
  return (
    <Card>
      <CardHead title={title} sub={sub} action={<span className="whitespace-nowrap text-sm text-muted"><span className="font-medium text-text">{money0(spent)}</span> of {money0(available)}</span>} />
      <ul className="space-y-1">
        {[...groupBy(lines, (l) => l.group_name)].map(([group, groupLines]) => (
          <li key={group}>
            <p className="flex justify-between px-1 pt-3 text-[13px] text-muted">
              <span>{group}</span>
              <span>{money0(groupLines.reduce((s, l) => s + l.spent, 0))} of {money0(groupLines.reduce((s, l) => s + l.available, 0))}</span>
            </p>
            <ul>
              {groupLines.map((l) => (
          <li key={l.category_id}>
            <button type="button" onClick={() => onEdit(l)} aria-label={`Edit the ${l.name} budget`} className="-mx-2 block w-[calc(100%+1rem)] rounded-xl px-2 py-2.5 text-left hover:bg-raised/60">
              <span className="flex items-center gap-3">
                <CategoryIcon icon={l.icon} color={l.color} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="truncate font-medium">{l.name}</span>
                    <span className={cn("shrink-0 font-medium", l.remaining < 0 && "text-bad")}>{money0(Math.abs(l.remaining))} {l.remaining < 0 ? "over" : "left"}</span>
                  </span>
                  <Progress className="my-1.5 h-1.5" value={l.available > 0 ? l.spent / l.available : l.spent > 0 ? 2 : 0} color={l.is_fixed ? "var(--accent)" : day !== undefined && l.spent > l.available * day ? "var(--warn)" : "var(--good)"} mark={l.is_fixed ? undefined : day} label={`${l.name} used`} />
                  <span className="flex justify-between gap-3 text-[13px] text-muted">
                    <span>{money0(l.spent)} of {money0(l.available)}</span>
                    {l.rollover && <span>{Math.round(l.carried) === 0 ? "Rolls over" : l.carried > 0 ? `${money0(l.carried)} carried in` : `${money0(-l.carried)} taken off for past overspending`}</span>}
                  </span>
                </span>
              </span>
            </button>
          </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function BudgetForm({ edit, month, taken, onClose }: { edit: Edit; month: string; taken: string[]; onClose: () => void }) {
  const [form, setForm] = useState(edit);
  const [scope, setScope] = useState<"forward" | "month">("forward");
  const [busy, setBusy] = useState(false);
  const categories = useCategories().filter((c) => c.kind === "expense" && !c.archived && (c.category_id === edit.category_id || !taken.includes(c.category_id)));
  const category = categories.find((c) => c.category_id === form.category_id);
  const save = async (amount: number | null) => {
    setBusy(true);
    const ok = await send("PUT", "/budgets", { category_id: form.category_id, month, amount, rollover: form.rollover, scope }, amount === null ? "Budget removed" : "Budget saved");
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(Number(form.amount)); }}>
      {edit.category_id ? (
        <p className="flex items-center gap-3 font-medium"><CategoryIcon icon={category?.icon} color={category?.color} /> {category?.name}
          <Link href={`/transactions${qs({ category_id: edit.category_id, from: `${month}-01`, to: monthEnd(`${month}-01`) })}`} className="ml-auto text-sm text-accent hover:underline">See transactions</Link>
        </p>
      ) : (
        <Field label="Category">
          <Select value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
            <option value="" disabled>Choose one</option>
            {categories.map((c) => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}
          </Select>
        </Field>
      )}
      <Field label="Monthly amount">
        <Input autoFocus inputMode="decimal" value={form.amount} placeholder="0" onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^\d.]/g, "") })} />
      </Field>
      <Field label="Applies to">
        <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
          <option value="forward">{formatMonth(`${month}-01`)} and every month after</option>
          <option value="month">{formatMonth(`${month}-01`)} only</option>
        </Select>
      </Field>
      <Switch label="Roll over" hint="Unspent money moves to next month. Overspending comes off it." checked={form.rollover} onChange={(rollover) => setForm({ ...form, rollover })} />
      <FormFooter onClose={onClose} busy={busy} disabled={!form.category_id || form.amount === "" || Number.isNaN(Number(form.amount))}>
        {edit.exists && <Button tone="danger" onClick={() => save(null)}>Remove</Button>}
      </FormFooter>
    </form>
  );
}
