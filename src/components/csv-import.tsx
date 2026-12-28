"use client";

import Papa from "papaparse";
import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { toast } from "sonner";
import { send } from "@/lib/api";
import { FIELDS, guessMapping, isCopilotExport, ledgerRows, ledgerTable, planImport, type Cells, type FieldName, type ImportPlan, type Mapping } from "@/lib/csv";
import { formatShort } from "@/lib/dates";
import { useAccounts, useCategories } from "@/lib/hooks";
import { AccountSelect } from "./pickers";
import { Amount } from "./transaction";
import { Button, cn, Field, Modal, Select, Switch } from "./ui";

type File_ = { name: string; headers: string[]; lines: Cells[] };
type SyncResult = { results: Record<string, { rows_inserted: number; rows_updated: number }> };
const LABEL: Record<FieldName, string> = {
  date: "Date", merchant: "Name", amount: "Amount", debit: "Money out column", credit: "Money in column", category: "Category", account: "Account",
  last4: "Account last 4", tags: "Tags", notes: "Notes", status: "Status", excluded: "Excluded", id: "Transaction ID",
};
const CHUNK = 2000;

export function CsvImport() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File_ | null>(null);
  const [over, setOver] = useState(false);
  const read = (f: File | undefined) => {
    if (!f) return;
    Papa.parse<Cells>(f, {
      header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.replace(/^\uFEFF/, "").trim(),
      complete: ({ data, meta }) => {
        if (!meta.fields?.length || data.length === 0) toast.error("That file has no rows to import.");
        else setFile({ name: f.name, headers: meta.fields.filter(Boolean), lines: data });
      },
      error: (e) => { toast.error(e.message); },
    });
  };
  const table = file && ledgerTable(file.headers);
  return (
    <>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files[0]); }}
        className={cn("flex flex-col items-center gap-3 rounded-xl border border-dashed p-6 text-center", over && "border-accent bg-accent/8")}
      >
        <p className="text-sm text-muted">Drop a CSV from your bank, Copilot Money, or an export from this app.</p>
        <Button onClick={() => input.current?.click()}><FileUp className="size-4" /> Choose a file</Button>
        <input ref={input} type="file" accept=".csv,text/csv" aria-label="CSV file" className="hidden" onChange={(e) => { read(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      <Modal wide open={file !== null} onClose={() => setFile(null)} title={`Import ${file?.name ?? ""}`} description={file && `${file.lines.length.toLocaleString()} rows`}>
        {file && (table ? <LedgerImport file={file} table={table} onClose={() => setFile(null)} /> : <TransactionImport file={file} onClose={() => setFile(null)} />)}
      </Modal>
    </>
  );
}

/** Sends rows in chunks. Every chunk is an idempotent upsert, so a retry after a failure is safe. */
async function push(table: string, rows: unknown[], extra: object, first: object = {}) {
  let [added, updated] = [0, 0];
  for (let i = 0; i < rows.length; i += CHUNK) {
    const r = await send<SyncResult>("POST", "/sync/batch", { source: "csv", ...extra, ...(i === 0 ? first : {}), [table]: rows.slice(i, i + CHUNK) });
    if (!r) return null;
    added += r.results[table].rows_inserted;
    updated += r.results[table].rows_updated;
  }
  return { added, updated };
}
const report = (r: { added: number; updated: number }) => toast.success(`${r.added.toLocaleString()} added${r.updated ? `, ${r.updated.toLocaleString()} already here` : ""}`);

function LedgerImport({ file, table, onClose }: { file: File_; table: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <p className="text-sm">This looks like the <strong className="font-semibold">{table.replace("_", " ")}</strong> table from a ledger. Rows keep their own keys, so importing it twice changes nothing.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>Cancel</Button>
        <Button tone="accent" busy={busy} onClick={async () => {
          setBusy(true);
          const r = await push(table, ledgerRows(file.lines), { notes: `Imported ${file.name}` });
          setBusy(false);
          if (r) { report(r); onClose(); }
        }}>Import {file.lines.length.toLocaleString()} rows</Button>
      </div>
    </>
  );
}

function TransactionImport({ file, onClose }: { file: File_; onClose: () => void }) {
  const accounts = useAccounts();
  const categories = useCategories();
  const [map, setMap] = useState<Mapping>(() => guessMapping(file.headers));
  const [flip, setFlip] = useState(() => isCopilotExport(file.headers));
  const [account, setAccount] = useState("");
  const [create, setCreate] = useState(true);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void planImport(file.lines, map, { flip, account_id: account, accounts }).then((p) => live && setPlan(p));
    return () => { live = false; };
  }, [file, map, flip, account, accounts]);
  const names = new Set(categories.flatMap((c) => [c.name.toLowerCase(), c.category_id]));
  const unknown = [...new Set(plan?.rows.flatMap((r) => (r.category && !names.has(r.category.toLowerCase()) ? [r.category] : [])))];
  const shown = FIELDS.filter((f) => !["debit", "credit"].includes(f) || !map.amount);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {shown.map((f) => (
          <Field key={f} label={LABEL[f]}>
            <Select value={map[f] ?? ""} onChange={(e) => setMap({ ...map, [f]: e.target.value || undefined })}>
              <option value="">Not in file</option>
              {file.headers.map((h) => <option key={h}>{h}</option>)}
            </Select>
          </Field>
        ))}
        <Field label="Put everything in"><AccountSelect none={map.account ? "The account in the file" : "Choose an account"} value={account} onChange={setAccount} /></Field>
      </div>
      <div className="border-t pt-2">
        <Switch label="Flip signs" hint="Turn on if purchases show in green below." checked={flip} onChange={setFlip} />
        {unknown.length > 0 && <Switch label={`Create ${unknown.length} new ${unknown.length === 1 ? "category" : "categories"}`} hint={unknown.slice(0, 6).join(", ") + (unknown.length > 6 ? "\u2026" : "")} checked={create} onChange={setCreate} />}
      </div>
      {plan && plan.rows.length > 0 && (
        <ul className="rounded-xl border text-sm">
          {plan.rows.slice(0, 5).map((r) => (
            <li key={r.transaction_id} className="flex gap-3 border-b px-3 py-2 last:border-0">
              <span className="w-14 shrink-0 text-muted">{formatShort(r.txn_date)}</span>
              <span className="min-w-0 flex-1 truncate">{r.merchant} <span className="text-muted">{r.category}</span></span>
              <Amount value={r.amount} className="font-medium" />
            </li>
          ))}
        </ul>
      )}
      {plan && plan.new_accounts.length > 0 && <p className="text-sm text-muted">Adds {plan.new_accounts.length === 1 ? "an account" : `${plan.new_accounts.length} accounts`}: {plan.new_accounts.map((a) => a.account_name).join(", ")}</p>}
      {plan && plan.problems.length > 0 && (
        <p className="text-sm text-warn">{plan.problems.length.toLocaleString()} {plan.problems.length === 1 ? "row" : "rows"} will be skipped. Line {plan.problems[0].line}: {plan.problems[0].reason}.</p>
      )}
      <div className="flex justify-end gap-2">
        <Button tone="quiet" onClick={onClose}>Cancel</Button>
        <Button tone="accent" busy={busy} disabled={!plan?.rows.length} onClick={async () => {
          if (!plan) return;
          setBusy(true);
          const r = await push("transactions", plan.rows, { create_categories: create, notes: `Imported ${file.name}` }, plan.new_accounts.length ? { accounts: plan.new_accounts } : {});
          setBusy(false);
          if (r) { report(r); onClose(); }
        }}>Import {(plan?.rows.length ?? 0).toLocaleString()} transactions</Button>
      </div>
    </div>
  );
}
