"use client";

import { CircleAlert, Copy, Pencil, Plus, RefreshCw, TriangleAlert, WalletMinimal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { copy, send, useApi } from "@/lib/api";
import { money } from "@/lib/format";
import {
  addressProblem, CHAIN_LABEL, EVM_CHAINS, guessKind, shortAddress, WALLET_KIND_LABEL, WALLET_KINDS, type EvmChain, type WalletKind,
} from "@/lib/wallets";
import type { SyncAllResult, SyncResult, Wallet } from "@/server/wallets";
import { Badge, Button, Card, CardHead, cn, Empty, Field, FormFooter, IconButton, Input, Loading, Modal, Segmented, Switch } from "./ui";

type List = { items: Wallet[]; total_value: number };
const useWallets = () => useApi<List>("/wallets");

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const nameOf = (w: Wallet) => w.label ?? shortAddress(w.address);
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** Says how one sync went. The reason for a problem is on the wallet itself, so it is not repeated. */
function report({ wallet, trades_added }: SyncResult) {
  if (wallet.last_sync_status === "error") toast.error(`${nameOf(wallet)} did not sync`);
  else if (wallet.last_sync_status === "partial") toast.warning(`${nameOf(wallet)} synced in part: ${money(wallet.value)}`);
  else toast.success(`${nameOf(wallet)} synced: ${money(wallet.value)}${trades_added ? `, ${plural(trades_added, "new trade")}` : ""}`);
}

async function syncOne(id: string) {
  const result = await send<SyncResult>("POST", `/wallets/${id}/sync`);
  if (result) report(result);
}

function useSyncAll() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const r = await send<SyncAllResult>("POST", "/wallets/sync");
    setBusy(false);
    if (!r) return;
    const done = r.ok + r.partial;
    const parts = [
      done > 0 && `${plural(done, "wallet")} synced${r.partial ? `, ${r.partial} in part` : ""}`,
      r.failed > 0 && `${r.failed} failed`,
      r.trades_added > 0 && plural(r.trades_added, "new trade"),
      r.waiting > 0 && `${r.waiting} left, sync again to continue`,
    ].filter(Boolean).join(", ");
    (r.failed ? toast.error : r.partial || r.waiting ? toast.warning : toast.success)(parts || "Every wallet is paused");
  };
  return [busy, run] as const;
}

/** Settings > Wallets. */
export function Wallets() {
  const { data, error, mutate } = useWallets();
  const [adding, setAdding] = useState(false);
  const [syncing, syncAll] = useSyncAll();
  if (!data) return <Loading error={error} retry={() => mutate()} rows={1} />;
  const none = data.items.length === 0;
  return (
    <>
      <Card>
        <CardHead
          title="Crypto wallets"
          sub={none ? undefined : `${money(data.total_value)} in ${plural(data.items.length, "wallet")}`}
          action={!none && (
            <div className="flex gap-2">
              <Button size="sm" busy={syncing} onClick={syncAll}>{!syncing && <RefreshCw className="size-3.5" />} Sync all</Button>
              <Button size="sm" tone="accent" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add</Button>
            </div>
          )}
        />
        {none ? (
          <Empty title="No wallets yet" action={<Button tone="accent" onClick={() => setAdding(true)}><Plus className="size-4" /> Add a wallet</Button>}>
            Paste a public address to see its balances, positions and Hyperliquid trades with everything else you own.
          </Empty>
        ) : <ul>{data.items.map((w) => <WalletRow key={w.id} wallet={w} locked={syncing} />)}</ul>}
      </Card>
      <Card>
        <CardHead title="What gets counted" />
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li><span className="font-medium text-text">EVM:</span> ETH, POL and HYPE, plus major tokens: stablecoins, wrapped and staked ETH, wrapped BTC, ARB and OP.</li>
          <li><span className="font-medium text-text">Solana:</span> SOL and major tokens such as USDC, USDT, JUP, JitoSOL and mSOL.</li>
          <li><span className="font-medium text-text">Hyperliquid:</span> spot, lent and staked tokens, perps, vaults, and your last 2,000 trades. Add the same address as EVM to include HyperEVM.</li>
          <li>Not counted: other tokens, NFTs, SOL in stake accounts, and deposits in DeFi apps outside Hyperliquid.</li>
        </ul>
        <p className="mt-3 text-sm text-muted">Balances change only when you sync. Syncing sends the address to public blockchain servers.</p>
      </Card>
      <AddWallet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function WalletRow({ wallet: w, locked }: { wallet: Wallet; locked: boolean }) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const failed = w.last_sync_status === "error";
  const Alert = failed ? CircleAlert : TriangleAlert;
  const copyAddress = (
    <button type="button" aria-label={`Copy address of ${nameOf(w)}`} title="Copy address" onClick={() => copy(w.address)} className="rounded p-1 text-muted hover:bg-raised hover:text-text"><Copy className="size-3.5" /></button>
  );
  return (
    <li className="border-t py-3 first:border-0 first:pt-0 last:pb-0" aria-label={nameOf(w)}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {w.account_id
              ? <Link href={`/accounts/${encodeURIComponent(w.account_id)}`} className="truncate font-medium hover:underline">{nameOf(w)}</Link>
              : <span className="truncate font-medium">{nameOf(w)}</span>}
            <Badge>{WALLET_KIND_LABEL[w.kind]}</Badge>
            {failed ? <Badge tone="bad">Failed</Badge> : w.last_sync_status === "partial" ? <Badge tone="warn">Partial</Badge> : w.last_sync_status === "ok" ? <Badge tone="good">Synced</Badge> : null}
            {!w.enabled && <Badge>Paused</Badge>}
          </p>
          <p className="mt-0.5 flex items-center gap-1 text-[13px] text-muted"><span className="font-mono" title={w.address}>{shortAddress(w.address)}</span> {copyAddress}</p>
          <p className="text-[13px] text-muted">
            {w.last_synced_at ? <>Last synced <span className="whitespace-nowrap">{when(w.last_synced_at)}</span></> : "Not synced yet"}
          </p>
          {w.kind === "evm" && (
            <p className="text-[13px] text-muted">{w.chains.length === EVM_CHAINS.length ? "All chains" : w.chains.map((c) => CHAIN_LABEL[c]).join(", ")}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <p className="font-semibold">{w.value === null ? "\u2013" : money(w.value)}</p>
          <div className="-mr-2 flex">
            <IconButton label={`Edit ${nameOf(w)}`} onClick={() => setEditing(true)}><Pencil className="size-4" /></IconButton>
            <IconButton label={`Sync ${nameOf(w)}`} disabled={busy || locked} onClick={async () => { setBusy(true); await syncOne(w.id); setBusy(false); }}>
              <RefreshCw className={cn("size-4", (busy || (locked && w.enabled)) && "animate-spin")} />
            </IconButton>
          </div>
        </div>
      </div>
      {w.last_sync_error && (
        <p className={cn("mt-2 flex gap-2 rounded-lg px-3 py-2 text-[13px]", failed ? "bg-bad/10 text-bad" : "bg-warn/10 text-warn")}>
          <Alert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{w.last_sync_error}</span>
        </p>
      )}
      {w.also_in.length > 0 && (
        <p className="mt-2 flex gap-2 rounded-lg bg-warn/10 px-3 py-2 text-[13px] text-warn">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">
            This address also looks to be in {w.also_in.map((a, i) => (
              <span key={a.account_id}>{i > 0 && ", "}<Link href={`/accounts/${encodeURIComponent(a.account_id)}`} className="font-medium underline">{a.name}</Link></span>
            ))}. If so it counts twice in your net worth. Remove one of them.
          </span>
        </p>
      )}
      <Modal open={editing} onClose={() => setEditing(false)} title={`Edit ${nameOf(w)}`}>
        <EditForm wallet={w} onClose={() => setEditing(false)} />
      </Modal>
    </li>
  );
}

function ChainPicker({ value, onChange }: { value: EvmChain[]; onChange: (v: EvmChain[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-[13px] font-medium text-muted">Chains</legend>
      <div className="flex flex-wrap gap-2">
        {EVM_CHAINS.map((c) => {
          const on = value.includes(c);
          return (
            <label key={c} className={cn("flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[13px] font-medium transition-colors hover:bg-raised has-focus-visible:border-accent", on ? "bg-raised" : "text-muted")}>
              <input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== c) : [...value, c])} className="size-3.5 accent-accent" />
              {CHAIN_LABEL[c]}
            </label>
          );
        })}
      </div>
      {value.length === 0 && <p className="mt-1 text-xs text-bad">Pick at least one chain</p>}
    </fieldset>
  );
}

export function AddWallet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Add a wallet" description="Paste its public address. A private key or recovery phrase is never needed.">
      <AddForm onClose={onClose} />
    </Modal>
  );
}

function AddForm({ onClose }: { onClose: () => void }) {
  const [address, setAddress] = useState("");
  const [picked, setPicked] = useState<WalletKind | null>(null);
  const [label, setLabel] = useState("");
  const [chains, setChains] = useState<EvmChain[]>([...EVM_CHAINS]);
  const [left, setLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const guess = guessKind(address);
  // Every 0x address fits both EVM and Hyperliquid, so a choice between those two stays.
  const kind = picked && !(guess && (guess === "solana") !== (picked === "solana")) ? picked : (guess ?? picked ?? "evm");
  const problem = addressProblem(kind, address);

  const save = async () => {
    setLeft(true);
    if (problem || (kind === "evm" && chains.length === 0)) return;
    setBusy(true);
    const wallet = await send<Wallet>("POST", "/wallets", { address: address.trim(), kind, label: label.trim() || null, ...(kind === "evm" ? { chains } : {}) });
    if (wallet) {
      await syncOne(wallet.id);
      onClose();
    }
    setBusy(false);
  };
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Address">
        <Input
          autoFocus autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={"0x\u2026 or a Solana address"} className="font-mono"
          value={address} onChange={(e) => setAddress(e.target.value)} onBlur={() => setLeft(address.trim() !== "")} aria-invalid={left && problem !== null} aria-describedby="wallet-problem"
        />
        <span id="wallet-problem" role="alert" className="block text-xs text-bad empty:hidden [&:not(:empty)]:mt-1">{left && problem}</span>
      </Field>
      <div>
        <p className="mb-1 text-[13px] font-medium text-muted">Type</p>
        <Segmented<WalletKind> label="Type" value={kind} onChange={setPicked} options={WALLET_KINDS.map((k) => ({ value: k, label: WALLET_KIND_LABEL[k] }))} />
        {kind === "hyperliquid" && <p className="mt-1 text-xs text-muted">Covers the exchange: spot, perps, staking and vaults. Add the address again as EVM for tokens on HyperEVM.</p>}
      </div>
      {kind === "evm" && <ChainPicker value={chains} onChange={setChains} />}
      <Field label="Label" hint="Optional. Shown on the account."><Input maxLength={60} placeholder="Cold storage" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      <FormFooter onClose={onClose} busy={busy} save={busy ? "Syncing" : "Add and sync"} />
    </form>
  );
}

function EditForm({ wallet: w, onClose }: { wallet: Wallet; onClose: () => void }) {
  const [label, setLabel] = useState(w.label ?? "");
  const [chains, setChains] = useState(w.chains);
  const [enabled, setEnabled] = useState(w.enabled);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const moved = w.kind === "evm" && (chains.length !== w.chains.length || chains.some((c) => !w.chains.includes(c)));

  const save = async () => {
    setBusy(true);
    const ok = await send("PATCH", `/wallets/${w.id}`, { label: label.trim() || null, enabled, ...(moved ? { chains } : {}) }, "Wallet saved");
    if (ok) {
      // The balance on screen is for the old chains until a sync.
      if (moved) await syncOne(w.id);
      onClose();
    }
    setBusy(false);
  };
  if (removing) {
    return (
      <>
        <p className="text-sm text-muted">This also deletes its account from Tidewater, with the balance history, positions and trades. Nothing happens to the wallet itself. To keep the history, turn off syncing instead.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button tone="quiet" onClick={() => setRemoving(false)}>Keep it</Button>
          <Button tone="danger" busy={busy} onClick={async () => {
            setBusy(true);
            if (!(await send("DELETE", `/wallets/${w.id}`, undefined, "Wallet removed"))) setBusy(false);
          }}>Remove wallet</Button>
        </div>
      </>
    );
  }
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div>
        <p className="mb-1 text-[13px] font-medium text-muted">{WALLET_KIND_LABEL[w.kind]} address</p>
        <p className="break-all font-mono text-[13px]">{w.address}</p>
      </div>
      <Field label="Label"><Input autoFocus maxLength={60} placeholder={shortAddress(w.address)} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      {w.kind === "evm" && <ChainPicker value={chains} onChange={setChains} />}
      <Switch label="Include when syncing all wallets" hint="Off, its last balance still counts in your net worth." checked={enabled} onChange={setEnabled} />
      <FormFooter onClose={onClose} busy={busy} disabled={w.kind === "evm" && chains.length === 0}>
        <Button tone="danger" onClick={() => setRemoving(true)}>Remove</Button>
      </FormFooter>
    </form>
  );
}

/** The strip at the top of Investments. */
export function WalletStrip() {
  const { data } = useWallets();
  const [adding, setAdding] = useState(false);
  const [syncing, syncAll] = useSyncAll();
  if (!data) return null;
  const { items } = data;
  const last = items.reduce((m, w) => ((w.last_synced_at ?? "") > m ? w.last_synced_at! : m), "");
  const troubled = items.filter((w) => w.last_sync_status === "error" || w.last_sync_status === "partial").length;
  return (
    <section aria-label="Crypto wallets" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border bg-surface px-4 py-3 text-sm">
      <WalletMinimal className="size-4.5 shrink-0 text-muted" aria-hidden />
      <p className="min-w-0 flex-1 basis-48">
        {items.length === 0 ? <>Track a crypto wallet <span className="text-muted">by pasting its address</span></> : (
          <>
            {money(data.total_value)} in {plural(items.length, "wallet")}
            <span className="mt-0.5 block text-muted sm:mt-0 sm:inline">{last ? <><span className="hidden sm:inline">, </span><span className="sm:hidden">Last synced </span><span className="hidden sm:inline">last synced </span><span className="whitespace-nowrap">{when(last)}</span></> : "Not synced yet"}</span>
            {troubled > 0 && <Link href="/settings?tab=wallets" className="ml-2 text-warn hover:underline">{troubled === 1 ? "1 needs a look" : `${troubled} need a look`}</Link>}
          </>
        )}
      </p>
      <div className="flex gap-2">
        {items.length === 0 ? <Button size="sm" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add wallet</Button> : (
          <>
            <Button size="sm" busy={syncing} onClick={syncAll}>{!syncing && <RefreshCw className="size-3.5" />} Sync wallets</Button>
            <Link href="/settings?tab=wallets" className="inline-flex h-8 items-center rounded-lg border px-2.5 text-[13px] font-medium hover:bg-raised">Manage wallets</Link>
          </>
        )}
      </div>
      <AddWallet open={adding} onClose={() => setAdding(false)} />
    </section>
  );
}
