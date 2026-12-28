"use client";

import { useState } from "react";
import { send } from "@/lib/api";
import { KIND_LABEL, KIND_ORDER } from "@/lib/kinds";
import type { Account, Kind } from "@/server/accounts";
import { Field, FormFooter, Input, Modal, Select, Switch, Textarea } from "./ui";

const NUMBERS = ["balance", "credit_limit", "statement_balance", "minimum_payment", "apr", "annual_fee", "statement_day", "due_day"] as const;
type NumberKey = (typeof NUMBERS)[number];

export function AccountModal({ open, account, onClose, onDelete }: { open: boolean; account?: Account; onClose: () => void; onDelete?: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title={account ? "Edit account" : "Add an account"}>
      <AccountForm account={account} onClose={onClose} onDelete={onDelete} />
    </Modal>
  );
}

function AccountForm({ account: a, onClose, onDelete }: { account?: Account; onClose: () => void; onDelete?: () => void }) {
  const [form, setForm] = useState({
    name: a?.name ?? "", institution: a?.institution ?? "", last4: a?.last4 ?? "", kind: a?.kind ?? ("cash" as Kind),
    notes: a?.notes ?? "", include: a?.include_in_net_worth ?? true, active: a?.active ?? true,
  });
  const [numbers, setNumbers] = useState(() => Object.fromEntries(NUMBERS.map((k) => [k, a?.[k]?.toString() ?? ""])) as Record<NumberKey, string>);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const number = (key: NumberKey, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input inputMode="decimal" value={numbers[key]} onChange={(e) => setNumbers({ ...numbers, [key]: e.target.value.replace(/[^\d.-]/g, "") })} />
    </Field>
  );
  const owed = form.kind === "credit" || form.kind === "loan";

  const save = async () => {
    setBusy(true);
    const changed = Object.fromEntries(
      NUMBERS.filter((k) => numbers[k] !== (a?.[k]?.toString() ?? "")).map((k) => [k, numbers[k] === "" ? null : Number(numbers[k])]),
    );
    if (changed.balance === null) delete changed.balance;
    const common = {
      institution: form.institution || null, last4: form.last4 || null, kind: form.kind, notes: form.notes || null,
      include_in_net_worth: form.include, active: form.active, ...changed,
    };
    const ok = a
      ? await send("PATCH", `/accounts/${encodeURIComponent(a.account_id)}`, { ...common, nickname: form.name.trim() === a.account_name ? null : form.name.trim() }, "Account saved")
      : await send("POST", "/accounts", { ...common, account_name: form.name.trim() }, "Account added");
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Name"><Input required value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          <Select value={form.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
            {KIND_ORDER.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </Select>
        </Field>
        {number("balance", owed ? "Amount owed" : "Balance", a?.balance_date ? "Changing it records a balance for today" : undefined)}
        <Field label="Institution"><Input value={form.institution} onChange={(e) => set({ institution: e.target.value })} /></Field>
        <Field label="Last 4 digits"><Input value={form.last4} maxLength={8} onChange={(e) => set({ last4: e.target.value })} /></Field>
        {form.kind === "credit" && number("credit_limit", "Credit limit")}
        {form.kind === "credit" && number("statement_balance", "Statement balance")}
        {owed && number("minimum_payment", "Minimum payment")}
        {owed && number("apr", "APR %")}
        {form.kind === "credit" && number("annual_fee", "Annual fee")}
        {form.kind === "credit" && number("statement_day", "Statement closes on day")}
        {owed && number("due_day", "Payment due on day")}
      </div>
      <Field label="Notes"><Textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} className="min-h-16" /></Field>
      <div>
        <Switch label="Count in net worth" checked={form.include} onChange={(include) => set({ include })} />
        {a && <Switch label="Open" hint="Closed accounts keep their history but leave your totals." checked={form.active} onChange={(active) => set({ active })} />}
      </div>
      <FormFooter onClose={onClose} busy={busy} disabled={!form.name.trim()} save={a ? "Save" : "Add account"}>
        {onDelete && <button type="button" onClick={onDelete} className="text-sm font-medium text-bad hover:underline">Delete account</button>}
      </FormFooter>
    </form>
  );
}
