"use client";

import { Copy, Download } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { CsvImport } from "@/components/csv-import";
import { snippets } from "@/components/snippets";
import { Wallets } from "@/components/wallets";
import { Badge, Button, Card, CardHead, cn, Empty, Field, IconButton, Input, Loading, Modal, PageHead, Segmented, Select, Switch, TableCard, td, th } from "@/components/ui";
import { copy, send, useApi } from "@/lib/api";
import { useAccounts, useQuery, useSettings, type DataStatus } from "@/lib/hooks";

const TABS = [{ value: "general", label: "General" }, { value: "connections", label: "Connections" }, { value: "wallets", label: "Wallets" }, { value: "api", label: "API and MCP" }, { value: "sync", label: "Sync" }, { value: "data", label: "Data" }] as const;
type Tab = (typeof TABS)[number]["value"];

export default function SettingsPage() {
  const [params, setQuery] = useQuery();
  const tab = TABS.find((t) => t.value === params.get("tab"))?.value ?? "general";
  return (
    <>
      <PageHead title="Settings">
        <Segmented<Tab> label="Section" value={tab} onChange={(v) => setQuery({ tab: v === "general" ? null : v })} options={[...TABS]} className="scroll-quiet max-w-full overflow-x-auto" />
      </PageHead>
      <div className={cn("space-y-4", tab !== "sync" && "max-w-3xl")}>
        {tab === "general" ? <General /> : tab === "connections" ? <Connections /> : tab === "wallets" ? <Wallets /> : tab === "api" ? <Api /> : tab === "sync" ? <Sync /> : <Data />}
      </div>
    </>
  );
}

function General() {
  const { data, error, mutate } = useSettings();
  if (!data) return <Loading error={error} retry={() => mutate()} rows={1} />;
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <>
      <Card>
        <CardHead title="Time zone" sub="Decides when a day and a month begin for budgets and due dates." />
        <Select aria-label="Time zone" value={data.timezone ?? ""} onChange={(e) => send("PATCH", "/settings", { timezone: e.target.value }, "Time zone saved")} className="max-w-xs">
          {[...new Set([data.timezone ?? "", ...zones])].filter(Boolean).map((z) => <option key={z} value={z}>{z.replaceAll("_", " ")}</option>)}
        </Select>
      </Card>
      <Card>
        <CardHead title="Sharing" sub={data.viewer ? `Signed in as ${data.viewer}` : undefined} />
        <Switch
          label="Share with everyone who can open this app"
          hint="Off, only you see this ledger, even if someone else can open the app. On, they can see and change everything here."
          checked={data.share_with_viewers}
          onChange={(share_with_viewers) => send("PATCH", "/settings", { share_with_viewers }, share_with_viewers ? "Sharing is on" : "Sharing is off")}
        />
      </Card>
    </>
  );
}

const subscribe = () => () => undefined;
const useOrigin = () => useSyncExternalStore(subscribe, () => window.location.origin, () => "");

function Connections() {
  const { data: wallets } = useApi<{ items: { id: string; label: string | null; last_synced_at: string | null; last_sync_status: string | null; last_sync_error: string | null }[] }>("/wallets");
  const { data: runs } = useApi<{ items: { started_at: string | null; source: string | null; status: string | null }[] }>("/sync/runs?limit=1");
  const last = runs?.items[0];
  const troubled = wallets?.items.filter((w) => w.last_sync_status && w.last_sync_status !== "ok") ?? [];
  return (
    <>
      <Card>
        <CardHead title="How data arrives" sub="Tidewater does not link a bank. These are the ways a ledger gets filled." />
        <ul className="space-y-3 text-sm">
          <li><span className="font-medium">REST API and MCP.</span> <span className="text-muted">A script or assistant pushes accounts, balances and transactions.</span></li>
          <li><span className="font-medium">CSV import.</span> <span className="text-muted">A bank, card, or Copilot export, on the Data tab.</span></li>
          <li><span className="font-medium">DuckDB push.</span> <span className="text-muted">The daily sync posts to /api/v1/sync/batch and /api/v1/sync/balances.</span></li>
          <li><span className="font-medium">Crypto wallets.</span> <span className="text-muted">Public addresses sync on the Wallets tab and through /api/v1/wallets/sync.</span></li>
        </ul>
      </Card>
      <Card>
        <CardHead title="Last sync" sub={last ? `${last.source ?? "Unknown"} · ${last.status ?? "unknown"}` : "Nothing has synced yet"} />
        {troubled.length === 0 ? <p className="text-sm text-muted">{wallets?.items.length ? "Every wallet synced cleanly." : "No wallets are tracked."}</p> : (
          <ul className="space-y-2 text-sm">
            {troubled.map((w) => (
              <li key={w.id}><Badge tone="warn">{w.last_sync_status}</Badge> <span className="font-medium">{w.label || "Wallet"}</span> <span className="text-muted">{w.last_sync_error}</span></li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Api() {
  const origin = useOrigin();
  const { data } = useSettings();
  const all = snippets(origin);
  const [pick, setPick] = useState(all[0].id);
  const snippet = all.find((s) => s.id === pick)!;
  const save = async () => {
    const res = await fetch("/api/v1/openapi.json");
    const spec = { ...(await res.json()), servers: [{ url: `${origin}/api/v1` }] };
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(spec, null, 2)], { type: "application/json" }));
    link.download = "openapi.json";
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <>
      <Card>
        <CardHead title="Addresses" />
        <Address label="REST API" value={`${origin}/api/v1`} />
        <Address label="OpenAPI 3.1" value={`${origin}/api/v1/openapi.json`} action={<Button size="sm" onClick={save}><Download className="size-3.5" /> Download</Button>} />
        <Address label="MCP server" value={`${origin}/api/mcp`} />
      </Card>
      <Card>
        <CardHead title="Keys" sub="A script or assistant outside this browser sends two headers." />
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="font-mono text-[13px]">Authorization: Bearer {"<FINANCE_API_TOKEN>"}</dt>
            <dd className="mt-1 text-muted">
              Lets a program into your ledger. Copy it from the Secrets card in the Grok Bot chat where this app was made.{" "}
              {data && !data.token_configured && <Badge tone="warn">Not set on this server</Badge>}
            </dd>
          </div>
          <div>
            <dt className="font-mono text-[13px]">x-cursor-app-token: {"<Grok Build API key>"}</dt>
            <dd className="mt-1 text-muted">
              Gets a program past this private app&apos;s sign-in. Make a key in your <a href="https://grok.com/dashboard" target="_blank" rel="noreferrer" className="text-accent hover:underline">Grok Build dashboard</a>. An assistant that can&apos;t send custom headers can&apos;t connect while the app is private.
            </dd>
          </div>
        </dl>
      </Card>
      <Card>
        <CardHead title="Set it up" />
        <Segmented label="Example" value={pick} onChange={setPick} options={all.map((s) => ({ value: s.id, label: s.label }))} className="scroll-quiet max-w-full overflow-x-auto" />
        <p className="mt-3 text-sm text-muted">{snippet.about}</p>
        <Code text={snippet.code} />
        <p className="mt-3 text-sm text-muted">Amounts are signed: negative is money out. Credit card and loan balances are what you owe, as a positive number.</p>
      </Card>
    </>
  );
}

function Address({ label, value, action }: { label: string; value: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 border-t py-2 text-sm first-of-type:border-0">
      <span className="w-28 text-muted max-sm:flex-1">{label}</span>
      <code className="min-w-0 flex-1 break-all max-sm:order-last max-sm:basis-full text-[13px]">{value}</code>
      <span className="flex items-center gap-1">
        {action}
        <IconButton label={`Copy ${label} address`} onClick={() => copy(value)}><Copy className="size-4" /></IconButton>
      </span>
    </div>
  );
}

function Code({ text }: { text: string }) {
  return (
    <div className="relative mt-3">
      <pre tabIndex={0} className="scroll-quiet overflow-x-auto rounded-xl border bg-bg p-4 pr-14 text-[13px] leading-relaxed">{text}</pre>
      <IconButton label="Copy example" className="absolute right-2 top-2 bg-surface" onClick={() => copy(text)}><Copy className="size-4" /></IconButton>
    </div>
  );
}

type Run = { run_id: string; started_at: string | null; source: string | null; rows_read: number | null; rows_inserted: number | null; status: string | null; notes: string | null };

function Sync() {
  const { data, error, mutate } = useApi<{ items: Run[] }>("/sync/runs?limit=100");
  if (!data) return <Loading error={error} retry={() => mutate()} rows={1} />;
  const when = (s: string) => new Date(`${s.replace(" ", "T").replace(/Z?$/, "Z")}`).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return data.items.length === 0 ? <Card><Empty title="Nothing has synced yet">Each push from a script and each CSV import is listed here.</Empty></Card> : (
    <TableCard label="Sync history">
      <thead className="border-b"><tr><th className={th}>When</th><th className={th}>Source</th><th className={th}>Result</th><th className={cn(th, "text-right")}>Read</th><th className={cn(th, "text-right")}>New</th><th className={th}>Details</th></tr></thead>
      <tbody>
        {data.items.map((r) => (
          <tr key={r.run_id} className="border-b align-top last:border-0">
            <td className={td}>{r.started_at ? when(r.started_at) : "\u2013"}</td>
            <td className={td}>{r.source}</td>
            <td className={td}><Badge tone={r.status === "success" || r.status === "ok" ? "good" : r.status === "error" ? "bad" : "plain"}>{r.status ?? "Unknown"}</Badge></td>
            <td className={cn(td, "text-right")}>{r.rows_read?.toLocaleString()}</td>
            <td className={cn(td, "text-right")}>{r.rows_inserted?.toLocaleString()}</td>
            <td className={cn(td, "min-w-72 whitespace-normal text-muted")}>{r.notes}</td>
          </tr>
        ))}
      </tbody>
    </TableCard>
  );
}

const EXPORTS = [
  ["transactions/export", "Transactions"], ["export/accounts", "Accounts"], ["export/balance_history", "Balances"], ["export/trades", "Trades"],
  ["export/cash_flows", "Cash flows"], ["export/positions_snapshots", "Positions"], ["export/ingest_runs", "Sync history"],
] as const;
const PHRASE = "erase everything";

function Data() {
  const { data, error, mutate } = useApi<DataStatus>("/data");
  const [ask, setAsk] = useState<"clear" | "reload" | "erase" | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const run = async (path: string, body: object, done: string) => {
    setBusy(true);
    const ok = await send("POST", path, body, done);
    setBusy(false);
    if (ok) setAsk(null);
  };
  const close = () => { setAsk(null); setTyped(""); };
  return (
    <>
      <Card>
        <CardHead title="Sample data" sub={data.has_sample
          ? `${data.sample_accounts} invented accounts and ${data.sample_transactions.toLocaleString()} invented transactions are in your ledger.`
          : "There is no sample data in your ledger."} />
        <div className="flex flex-wrap gap-2">
          {data.has_sample && <Button tone="accent" onClick={() => setAsk("clear")}>Clear sample data</Button>}
          <Button onClick={() => setAsk("reload")}>{data.has_sample ? "Reset sample data" : "Load sample data"}</Button>
        </div>
      </Card>
      <Card><CardHead title="Import a CSV" /><CsvImport /></Card>
      <Card>
        <CardHead title="Import lots" sub="Fidelity unrealized gain/loss or open lots, or a Robinhood activity CSV. Earlier buys replace the estimated residual lot." />
        <LotImport />
      </Card>
      <Card>
        <CardHead title="Export" sub="Ledger tables keep the same columns as your DuckDB file." />
        <div className="flex flex-wrap gap-2">
          {EXPORTS.map(([path, label]) => (
            <a key={path} href={`/api/v1/${path}.csv`} download className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-raised"><Download className="size-4 text-muted" /> {label}</a>
          ))}
        </div>
      </Card>
      <Card>
        <CardHead title="Erase everything" sub="Deletes every account, wallet, transaction, budget, rule and trade, real or sample. Categories and settings stay." />
        <Button tone="danger" onClick={() => setAsk("erase")}>Erase everything</Button>
      </Card>
      <Modal open={ask === "clear"} onClose={close} title="Clear sample data?" description="Removes the invented accounts and everything in them. Anything you added or edited yourself stays.">
        <div className="flex justify-end gap-2"><Button tone="quiet" onClick={close}>Cancel</Button><Button tone="accent" busy={busy} onClick={() => run("/data/clear-sample", {}, "Sample data cleared")}>Clear it</Button></div>
      </Modal>
      <Modal open={ask === "reload"} onClose={close} title={data.has_sample ? "Reset sample data?" : "Load sample data?"} description={data.has_sample ? "Replaces the invented data with a fresh copy, dated from today. Your own data stays." : "Adds invented accounts, transactions, budgets and trades next to anything already here."}>
        <div className="flex justify-end gap-2"><Button tone="quiet" onClick={close}>Cancel</Button><Button tone="accent" busy={busy} onClick={() => run("/data/reload-sample", {}, "Sample data is ready")}>{data.has_sample ? "Reset it" : "Load it"}</Button></div>
      </Modal>
      <Modal open={ask === "erase"} onClose={close} title="Erase everything?" description="This can't be undone. Export first if you might want any of it back.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run("/data/erase", { confirm: PHRASE }, "Everything is erased").then(() => setTyped("")); }}>
          <Field label={`Type "${PHRASE}" to confirm`}><Input autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
          <div className="flex justify-end gap-2"><Button tone="quiet" onClick={close}>Cancel</Button><Button type="submit" tone="danger" busy={busy} disabled={typed.trim().toLowerCase() !== PHRASE}>Erase everything</Button></div>
        </form>
      </Modal>
    </>
  );
}

function LotImport() {
  const accounts = useAccounts().filter((account) => account.kind === "investment" || account.kind === "crypto");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select aria-label="Account" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="max-w-xs">
        <option value="">Account</option>
        {accounts.map((account) => <option key={account.account_id} value={account.account_id}>{account.name}</option>)}
      </Select>
      <Input type="file" accept=".csv,text/csv" aria-label="Lot CSV" disabled={!accountId || busy} onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file || !accountId) return;
        setBusy(true);
        const csv = await file.text();
        await send("POST", "/investments/lots/import", { csv, account_id: accountId, filename: file.name }, "Lots imported");
        setBusy(false);
      }} />
    </div>
  );
}
