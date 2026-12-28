"use client";

import { useEffect, useState } from "react";
import { send, type RequestError } from "@/lib/api";
import { money, money0 } from "@/lib/format";
import { useAccounts, useCategories } from "@/lib/hooks";
import type { Rule } from "@/server/rules";
import { AccountSelect, CategoryField, TagInput } from "./pickers";
import { Button, DeleteButton, Field, FormFooter, Input, Modal, Select, Skeleton, Switch } from "./ui";

/** Puts a rule into words: what it looks for, then what it does. */
export function useRuleText() {
  const accounts = useAccounts();
  const categories = useCategories();
  return (r: Rule) => {
    const when = [
      r.pattern && (r.match_type === "regex" ? `Matches ${r.pattern}` : r.match_type === "exact" ? `Is exactly "${r.pattern}"` : `Contains "${r.pattern}"`),
      r.account_id && `in ${accounts.find((a) => a.account_id === r.account_id)?.name ?? r.account_id}`,
      r.min_amount !== null && r.max_amount !== null ? `between ${money0(r.min_amount)} and ${money0(r.max_amount)}`
        : r.min_amount !== null ? `${money(r.min_amount)} or more` : r.max_amount !== null ? `${money(r.max_amount)} or less` : null,
    ].filter(Boolean).join(", ");
    const then = [
      r.set_category_id && (categories.find((c) => c.category_id === r.set_category_id)?.name ?? r.set_category_id),
      r.rename_to && `rename to "${r.rename_to}"`,
      r.add_tags.length > 0 && `tag ${r.add_tags.join(", ")}`,
      r.set_excluded === true && "exclude from budget",
      r.set_excluded === false && "include in budget",
      r.mark_reviewed && "mark reviewed",
    ].filter(Boolean).join(", ");
    return { when: when || "Every transaction", then: then || "does nothing" };
  };
}

export function RuleModal({ rule, onClose, onSaved }: { rule: Partial<Rule> | null; onClose: () => void; onSaved: (r: Rule) => void }) {
  return (
    <Modal open={rule !== null} onClose={onClose} title={rule?.rule_id ? "Edit rule" : "New rule"} description="New transactions run through your rules as they arrive.">
      {rule && <RuleForm rule={rule} onClose={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function RuleForm({ rule: r, onClose, onSaved }: { rule: Partial<Rule>; onClose: () => void; onSaved: (r: Rule) => void }) {
  const [form, setForm] = useState({
    match_type: r.match_type ?? ("contains" as Rule["match_type"]), pattern: r.pattern ?? "", account_id: r.account_id ?? "",
    min: r.min_amount?.toString() ?? "", max: r.max_amount?.toString() ?? "", category: r.set_category_id ?? null, tags: r.add_tags ?? [],
    rename: r.rename_to ?? "", excluded: r.set_excluded === true ? "exclude" : r.set_excluded === false ? "include" : "", reviewed: r.mark_reviewed ?? false, priority: String(r.priority ?? 100),
  });
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const digits = (s: string) => s.replace(/[^\d.]/g, "");
  const looks = form.pattern.trim() || form.account_id || form.min || form.max;
  const acts = form.category || form.tags.length || form.rename.trim() || form.excluded || form.reviewed;
  const save = async () => {
    setBusy(true);
    const saved = await send<Rule>(r.rule_id ? "PATCH" : "POST", r.rule_id ? `/rules/${r.rule_id}` : "/rules", {
      match_type: form.match_type, pattern: form.pattern.trim(), account_id: form.account_id || null,
      min_amount: form.min ? Number(form.min) : null, max_amount: form.max ? Number(form.max) : null,
      set_category_id: form.category, add_tags: form.tags, rename_to: form.rename.trim() || null,
      set_excluded: form.excluded ? form.excluded === "exclude" : null, mark_reviewed: form.reviewed, priority: Number(form.priority) || 0,
    });
    setBusy(false);
    if (saved) onSaved(saved);
  };
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">When a transaction</legend>
        <div className="grid grid-cols-[8.5rem_1fr] gap-2">
          <Select aria-label="How to match" value={form.match_type} onChange={(e) => set({ match_type: e.target.value as Rule["match_type"] })}>
            <option value="contains">contains</option><option value="exact">is exactly</option><option value="regex">matches regex</option>
          </Select>
          <Input aria-label="Text to match" autoFocus={!r.pattern} value={form.pattern} placeholder={form.match_type === "regex" ? "uber|lyft" : "Merchant name"} onChange={(e) => set({ pattern: e.target.value })} className={form.match_type === "regex" ? "font-mono" : ""} />
        </div>
        <Field label="In account"><AccountSelect none="Any account" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="At least"><Input inputMode="decimal" placeholder="Any amount" value={form.min} onChange={(e) => set({ min: digits(e.target.value) })} /></Field>
          <Field label="At most"><Input inputMode="decimal" placeholder="Any amount" value={form.max} onChange={(e) => set({ max: digits(e.target.value) })} /></Field>
        </div>
      </fieldset>
      <fieldset className="space-y-3 border-t pt-4">
        <legend className="float-left mb-2 w-full text-sm font-semibold">Then</legend>
        <div className="clear-both"><p className="mb-1 text-[13px] font-medium text-muted">Set category</p><CategoryField value={form.category} onChange={(category) => set({ category })} placeholder="Leave as is" /></div>
        <Field label="Rename to"><Input value={form.rename} placeholder="Leave as is" onChange={(e) => set({ rename: e.target.value })} /></Field>
        <div><p className="mb-1 text-[13px] font-medium text-muted">Add tags</p><TagInput value={form.tags} onChange={(tags) => set({ tags })} /></div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Budget"><Select value={form.excluded} onChange={(e) => set({ excluded: e.target.value })}><option value="">Leave as is</option><option value="exclude">Exclude</option><option value="include">Include</option></Select></Field>
          <Field label="Order" hint="Lower runs first"><Input inputMode="numeric" value={form.priority} onChange={(e) => set({ priority: e.target.value.replace(/\D/g, "") })} /></Field>
        </div>
        <Switch label="Mark as reviewed" checked={form.reviewed} onChange={(reviewed) => set({ reviewed })} />
      </fieldset>
      <FormFooter onClose={onClose} busy={busy} disabled={!looks || !acts} save="Save rule">
        {r.rule_id && <DeleteButton label="Delete rule" onDelete={async () => { onClose(); await send("DELETE", `/rules/${r.rule_id}`, undefined, "Rule deleted"); }} />}
      </FormFooter>
    </form>
  );
}

type Preview = { matched: number; changed: number; kept_manual: number };

/** Shows what applying a rule to past transactions would change, then does it. */
export function ApplyModal({ target, onClose }: { target: Rule | "all" | null; onClose: () => void }) {
  return (
    <Modal open={target !== null} onClose={onClose} title={target === "all" ? "Apply every rule to past transactions" : "Apply to past transactions"}>
      {target && <Apply path={target === "all" ? "/rules/apply" : `/rules/${target.rule_id}/apply`} onClose={onClose} />}
    </Modal>
  );
}

function Apply({ path, onClose }: { path: string; onClose: () => void }) {
  const [overwrite, setOverwrite] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/v1${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dry_run: true, overwrite_manual: overwrite }) })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error.message);
        if (live) setPreview(body);
      })
      .catch((e: RequestError) => live && setError(e.message));
    return () => { live = false; };
  }, [path, overwrite]);
  const n = (x: number) => `${x.toLocaleString()} ${x === 1 ? "transaction" : "transactions"}`;
  if (error) return <p className="text-sm text-bad">{error}</p>;
  if (!preview) return <Skeleton className="h-20 bg-raised" />;
  return (
    <>
      <p className="text-sm">
        {n(preview.matched)} {preview.matched === 1 ? "matches" : "match"}. <strong className="font-semibold">{preview.changed === 0 ? "Nothing would change." : `${n(preview.changed)} would change.`}</strong>
      </p>
      {(preview.kept_manual > 0 || overwrite) && (
        <div className="mt-3 border-t pt-2">
          <Switch label="Replace categories picked by hand" hint={overwrite ? undefined : `${n(preview.kept_manual)} would keep the category you chose.`} checked={overwrite} onChange={setOverwrite} />
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>{preview.changed === 0 ? "Close" : "Not now"}</Button>
        {preview.changed > 0 && (
          <Button tone="accent" busy={busy} onClick={async () => {
            setBusy(true);
            const done = await send<Preview>("POST", path, { overwrite_manual: overwrite }, `${n(preview.changed)} updated`);
            setBusy(false);
            if (done) onClose();
          }}>Update {n(preview.changed)}</Button>
        )}
      </div>
    </>
  );
}
