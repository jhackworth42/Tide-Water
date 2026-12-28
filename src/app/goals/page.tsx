"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { AccountSelect } from "@/components/pickers";
import { Badge, Button, Card, CardHead, Empty, Field, FormFooter, Input, Loading, Modal, PageHead, Progress, Select, Stat, Textarea } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { money0, percent } from "@/lib/format";
import type { Goal, GoalStatus } from "@/server/goals";

type Goals = { items: Goal[]; saved: number; target: number; remaining: number };

export default function GoalsPage() {
  const { data, error, mutate } = useApi<Goals>("/goals");
  const [draft, setDraft] = useState<Partial<Goal> | null>(null);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const groups: [GoalStatus, string][] = [["active", "Saving"], ["ready", "Ready to spend"], ["archived", "Archived"]];
  return (
    <>
      <PageHead title="Goals" sub={data.items.length > 0 ? `${money0(data.saved)} saved toward ${money0(data.target)}` : undefined}>
        <Button tone="accent" onClick={() => setDraft({})}><Plus className="size-4" /> Add goal</Button>
      </PageHead>
      {data.items.length === 0 ? (
        <Card><Empty title="No goals yet" action={<Button tone="accent" onClick={() => setDraft({})}>Add a goal</Button>}>Name a target, and optionally tie it to an account balance.</Empty></Card>
      ) : (
        <>
          <Card className="mb-4">
            <dl className="grid grid-cols-3 gap-4">
              <Stat label="Saved" value={money0(data.saved)} />
              <Stat label="Target" value={money0(data.target)} />
              <Stat label="Still to save" value={money0(data.remaining)} />
            </dl>
          </Card>
          <div className="space-y-4">
            {groups.map(([status, label]) => {
              const items = data.items.filter((g) => g.status === status);
              if (items.length === 0) return null;
              return (
                <Card key={status}>
                  <CardHead title={label} />
                  <ul className="space-y-3">
                    {items.map((g) => (
                      <li key={g.goal_id}>
                        <button type="button" onClick={() => setDraft(g)} className="-mx-2 block w-[calc(100%+1rem)] rounded-xl px-2 py-2 text-left hover:bg-raised/60">
                          <span className="flex items-baseline justify-between gap-3 text-sm">
                            <span className="font-medium">{g.name}</span>
                            <span>{money0(g.saved_amount)} of {money0(g.target_amount)}</span>
                          </span>
                          <Progress className="my-1.5 h-1.5" value={Math.min(1, g.progress)} label={`${g.name} progress`} color={g.status === "ready" ? "var(--good)" : "var(--accent)"} />
                          <span className="flex flex-wrap gap-x-3 text-[13px] text-muted">
                            <span>{percent(g.progress, 0)}</span>
                            {g.account_name && <span>{g.account_name}</span>}
                            {g.target_date && <span>By {formatShort(g.target_date)}</span>}
                            {g.monthly_needed !== null && <span>{money0(g.monthly_needed)} a month to finish on time</span>}
                            {g.status === "ready" && <Badge tone="good">Ready</Badge>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Card>
              );
            })}
          </div>
        </>
      )}
      <Modal open={draft !== null} onClose={() => setDraft(null)} title={draft?.goal_id ? "Edit goal" : "Add a goal"}>
        {draft && <GoalForm draft={draft} onClose={() => setDraft(null)} />}
      </Modal>
    </>
  );
}

function GoalForm({ draft, onClose }: { draft: Partial<Goal>; onClose: () => void }) {
  const [form, setForm] = useState({
    name: draft.name ?? "",
    target_amount: draft.target_amount?.toString() ?? "",
    saved_amount: draft.saved_amount?.toString() ?? "0",
    target_date: draft.target_date ?? "",
    account_id: draft.account_id ?? "",
    status: draft.status ?? "active",
    notes: draft.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const save = async () => {
    setBusy(true);
    const body = {
      name: form.name.trim(),
      target_amount: Number(form.target_amount),
      saved_amount: Number(form.saved_amount) || 0,
      target_date: form.target_date || null,
      account_id: form.account_id || null,
      status: form.status,
      notes: form.notes || null,
    };
    const ok = await send(draft.goal_id ? "PATCH" : "POST", draft.goal_id ? `/goals/${draft.goal_id}` : "/goals", body, "Goal saved");
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Name"><Input required value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Target"><Input required inputMode="decimal" value={form.target_amount} onChange={(e) => set({ target_amount: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
        <Field label="Saved so far" hint={form.account_id ? "An account balance replaces this." : undefined}>
          <Input inputMode="decimal" value={form.saved_amount} onChange={(e) => set({ saved_amount: e.target.value.replace(/[^\d.]/g, "") })} />
        </Field>
        <Field label="Target date"><Input type="date" value={form.target_date} onChange={(e) => set({ target_date: e.target.value })} /></Field>
        <Field label="Status">
          <Select value={form.status} onChange={(e) => set({ status: e.target.value as GoalStatus })}>
            <option value="active">Saving</option>
            <option value="ready">Ready to spend</option>
            <option value="archived">Archived</option>
          </Select>
        </Field>
      </div>
      <Field label="Account"><AccountSelect none="Track the amount by hand" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
      <Field label="Notes"><Textarea className="min-h-16" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      <FormFooter onClose={onClose} busy={busy} disabled={!form.name.trim() || !(Number(form.target_amount) > 0)}>
        {draft.goal_id && <Button tone="danger" onClick={async () => { onClose(); await send("DELETE", `/goals/${draft.goal_id}`, undefined, "Goal deleted"); }}>Delete</Button>}
      </FormFooter>
    </form>
  );
}
