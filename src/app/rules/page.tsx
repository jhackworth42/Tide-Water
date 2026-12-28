"use client";

import { ArrowRight, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { CategoryIcon, ICONS } from "@/components/icons";
import { ApplyModal, RuleModal, useRuleText } from "@/components/rules";
import { Badge, Button, Card, CardHead, cn, Empty, Field, FormFooter, IconButton, Input, Loading, Modal, PageHead, Segmented, Select, Switch } from "@/components/ui";
import { qs, send, useApi } from "@/lib/api";
import { groupBy } from "@/lib/group";
import { useQuery } from "@/lib/hooks";
import type { Category } from "@/server/categories";
import type { Rule } from "@/server/rules";

export default function RulesPage() {
  const [params, setQuery] = useQuery();
  const tab = params.get("tab") === "categories" ? "categories" : "rules";
  const [rule, setRule] = useState<Partial<Rule> | null>(() => {
    const pattern = params.get("pattern");
    return pattern ? { pattern, set_category_id: params.get("category") } : null;
  });
  const [category, setCategory] = useState<Partial<Category> | null>(null);
  const [apply, setApply] = useState<Rule | "all" | null>(null);
  const closeRule = () => {
    setRule(null);
    if (params.get("pattern")) setQuery({ pattern: null, category: null });
  };
  return (
    <>
      <PageHead title="Rules & categories">
        <Segmented label="Section" value={tab} onChange={(v) => setQuery({ tab: v === "rules" ? null : v })} options={[{ value: "rules", label: "Rules" }, { value: "categories", label: "Categories" }]} />
        {tab === "rules" && <Button onClick={() => setApply("all")}>Apply all to past</Button>}
        <Button tone="accent" onClick={() => (tab === "rules" ? setRule({}) : setCategory({}))}><Plus className="size-4" /> {tab === "rules" ? "New rule" : "New category"}</Button>
      </PageHead>
      {tab === "rules" ? <Rules onEdit={setRule} onApply={setApply} /> : <Categories onEdit={setCategory} />}
      <RuleModal rule={rule} onClose={closeRule} onSaved={(saved) => { closeRule(); setApply(saved); }} />
      <ApplyModal target={apply} onClose={() => setApply(null)} />
      <Modal open={category !== null} onClose={() => setCategory(null)} title={category?.category_id ? "Edit category" : "New category"}>
        {category && <CategoryForm category={category} onClose={() => setCategory(null)} />}
      </Modal>
    </>
  );
}

function Rules({ onEdit, onApply }: { onEdit: (r: Partial<Rule>) => void; onApply: (r: Rule) => void }) {
  const { data, error, mutate } = useApi<{ items: Rule[] }>("/rules");
  const describe = useRuleText();
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  if (data.items.length === 0) {
    return <Card><Empty title="No rules yet" action={<Button tone="accent" onClick={() => onEdit({})}>New rule</Button>}>A rule sorts, renames, tags or excludes transactions as they come in.</Empty></Card>;
  }
  return (
    <>
      <p className="mb-3 text-sm text-muted">Rules run from top to bottom. The first one to set a field wins.</p>
      <ul className="overflow-hidden rounded-2xl border bg-surface">
        {data.items.map((r) => {
          const { when, then } = describe(r);
          return (
            <li key={r.rule_id} className={cn("flex items-center gap-3 border-b px-4 py-3 last:border-0", !r.enabled && "text-muted")}>
              <button type="button" onClick={() => onEdit(r)} className="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-0.5 text-left text-sm sm:flex-row sm:items-center">
                <span className="min-w-0 break-words sm:flex-1">{when}</span>
                <ArrowRight className="hidden size-4 shrink-0 text-muted sm:block" />
                <span className="min-w-0 break-words font-medium sm:flex-1">{then}</span>
              </button>
              <Button size="sm" onClick={() => onApply(r)}>Apply to past</Button>
              <div aria-label="On" className="[&_label]:sr-only">
                <Switch label={`Rule on: ${when}`} checked={r.enabled} onChange={(enabled) => send("PATCH", `/rules/${r.rule_id}`, { enabled })} />
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const KIND: Record<Category["kind"], string> = { expense: "Spending", income: "Income", transfer: "Transfer" };

function Categories({ onEdit }: { onEdit: (c: Partial<Category>) => void }) {
  const { data, error, mutate } = useApi<{ items: Category[] }>("/categories");
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {[...groupBy(data.items, (c) => c.group_name)].map(([group, items]) => (
        <Card key={group}>
          <CardHead title={group} />
          <ul className="-mb-2">
            {items.map((c) => (
              <li key={c.category_id} className="flex items-center gap-3 border-t py-2 text-sm">
                <CategoryIcon icon={c.icon} color={c.color} size="sm" />
                <span className={cn("min-w-0 flex-1 truncate", c.archived && "text-muted")}>{c.name}</span>
                {c.archived ? <Badge>Hidden</Badge> : c.kind !== "expense" ? <Badge>{KIND[c.kind]}</Badge> : c.is_fixed && <Badge>Fixed</Badge>}
                <IconButton label={`Edit ${c.name}`} className="size-7" onClick={() => onEdit(c)}><Pencil className="size-3.5" /></IconButton>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function CategoryForm({ category: c, onClose }: { category: Partial<Category>; onClose: () => void }) {
  const all = useApi<{ items: Category[] }>("/categories").data?.items ?? [];
  const [form, setForm] = useState({
    name: c.name ?? "", group_name: c.group_name ?? "Other", kind: c.kind ?? ("expense" as Category["kind"]), icon: c.icon ?? "circle",
    color: c.color ?? "#5f9bf5", is_fixed: c.is_fixed ?? false, archived: c.archived ?? false,
  });
  const [deleting, setDeleting] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  if (deleting) {
    return (
      <div className="space-y-4">
        <Field label="Move its transactions to">
          <Select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
            <option value="">Uncategorized</option>
            {all.filter((x) => x.category_id !== c.category_id).map((x) => <option key={x.category_id} value={x.category_id}>{x.name}</option>)}
          </Select>
        </Field>
        <p className="text-sm text-muted">Its budget is removed too. This can&apos;t be undone.</p>
        <div className="flex justify-end gap-2">
          <Button tone="quiet" onClick={() => setDeleting(false)}>Back</Button>
          <Button tone="danger" onClick={async () => { onClose(); await send("DELETE", `/categories/${c.category_id}${qs({ move_to: moveTo })}`, undefined, `${c.name} deleted`); }}>Delete {c.name}</Button>
        </div>
      </div>
    );
  }
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      const ok = await send(c.category_id ? "PATCH" : "POST", c.category_id ? `/categories/${c.category_id}` : "/categories", { ...form, name: form.name.trim(), group_name: form.group_name.trim() || "Other" }, "Category saved");
      setBusy(false);
      if (ok) onClose();
    }}>
      <div className="flex items-end gap-3">
        <CategoryIcon icon={form.icon} color={form.color} />
        <Field label="Name" className="flex-1"><Input required maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <label className="block"><span className="mb-1 block text-[13px] font-medium text-muted">Color</span><input type="color" value={form.color} onChange={(e) => set({ color: e.target.value })} className="h-9 w-12 rounded-lg border bg-bg p-1" /></label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Group"><Input list="category-groups" maxLength={60} value={form.group_name} onChange={(e) => set({ group_name: e.target.value })} /></Field>
        <Field label="Counts as"><Select value={form.kind} onChange={(e) => set({ kind: e.target.value as Category["kind"] })}>{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
      </div>
      <datalist id="category-groups">{[...new Set(all.map((x) => x.group_name))].map((g) => <option key={g} value={g} />)}</datalist>
      <div role="radiogroup" aria-label="Icon" className="grid grid-cols-9 gap-1">
        {Object.entries(ICONS).map(([key, Icon]) => (
          <button key={key} type="button" role="radio" aria-checked={form.icon === key} aria-label={key.replaceAll("-", " ")} onClick={() => set({ icon: key })}
            className={cn("flex h-9 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-text", form.icon === key && "bg-raised text-text ring-1 ring-accent")}><Icon className="size-4" /></button>
        ))}
      </div>
      {form.kind === "expense" && <Switch label="Fixed cost" hint="Bills like rent, budgeted but not paced by day." checked={form.is_fixed} onChange={(is_fixed) => set({ is_fixed })} />}
      {c.category_id && <Switch label="Hide from pickers" checked={form.archived} onChange={(archived) => set({ archived })} />}
      <FormFooter onClose={onClose} busy={busy} disabled={!form.name.trim()}>
        {c.category_id && <button type="button" onClick={() => setDeleting(true)} className="text-sm font-medium text-bad hover:underline">Delete</button>}
      </FormFooter>
    </form>
  );
}
