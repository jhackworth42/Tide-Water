"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AccountModal } from "@/components/account-form";
import { Badge, Button, Card, cn, Empty, Loading, PageHead } from "@/components/ui";
import { useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { money, money0, percent, signed0 } from "@/lib/format";
import { groupBy } from "@/lib/group";
import { KIND_COLOR, KIND_LABEL, KIND_ORDER } from "@/lib/kinds";
import type { Account } from "@/server/accounts";

export default function AccountsPage() {
  const { data, error, mutate } = useApi<{ items: Account[] }>("/accounts?include_inactive=true");
  const [adding, setAdding] = useState(false);
  const loaded = data !== undefined;
  // The sections only exist once the accounts arrive, after the browser has already tried the hash.
  useEffect(() => {
    if (loaded && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [loaded]);
  if (!data) return <Loading error={error} retry={() => mutate()} />;

  const open = data.items.filter((a) => a.active);
  const closed = data.items.filter((a) => !a.active);
  const groups = groupBy(open, (a) => a.kind);
  const net = open.filter((a) => a.include_in_net_worth).reduce((s, a) => s + a.net_value, 0);
  return (
    <>
      <PageHead title="Accounts" sub={open.length > 0 && `Net worth ${money0(net)} across ${open.length} accounts`}>
        <Button tone="accent" onClick={() => setAdding(true)}><Plus className="size-4" /> Add account</Button>
      </PageHead>
      {data.items.length === 0 && (
        <Card><Empty title="No accounts yet" action={<Button tone="accent" onClick={() => setAdding(true)}>Add account</Button>}>Add one by hand, or push them from your sync script.</Empty></Card>
      )}
      <div className="space-y-6">
        {KIND_ORDER.filter((k) => groups.has(k)).map((kind) => {
          const list = groups.get(kind)!;
          return (
            <section key={kind} id={kind} className="scroll-mt-20">
              <div className="mb-2 flex items-center gap-2 px-1">
                <span className="size-2.5 rounded-full" style={{ background: KIND_COLOR[kind] }} />
                <h2 className="font-semibold">{KIND_LABEL[kind]}</h2>
                {kind === "credit" && <Link href="/cards" className="text-[13px] font-medium text-accent hover:underline">Limits and credits</Link>}
                <span className="ml-auto font-semibold">{money(list.reduce((s, a) => s + a.balance, 0))}</span>
              </div>
              <List accounts={list} />
            </section>
          );
        })}
        {closed.length > 0 && (
          <section>
            <h2 className="mb-2 px-1 font-semibold text-muted">Closed</h2>
            <List accounts={closed} />
          </section>
        )}
      </div>
      <AccountModal open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function List({ accounts }: { accounts: Account[] }) {
  return (
    <ul className="overflow-hidden rounded-2xl border bg-surface">
      {accounts.map((a) => {
        const moved = a.kind === "credit" || a.kind === "loan" ? -a.change_30d : a.change_30d;
        return (
          <li key={a.account_id} className="border-b last:border-0">
            <Link href={`/accounts/${encodeURIComponent(a.account_id)}`} className={cn("flex items-center gap-3 px-4 py-3 hover:bg-raised/50", !a.active && "text-muted")}>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{a.name}</span>{!a.include_in_net_worth && <Badge>Not in net worth</Badge>}</span>
                <span className="mt-0.5 block truncate text-[13px] text-muted">
                  {[a.institution, a.last4 && `ending ${a.last4}`, a.utilization !== null && `${percent(a.utilization, 0)} of limit`].filter(Boolean).join(", ")}
                </span>
              </span>
              <span className="text-right">
                <span className="block text-sm font-medium">{money(a.balance)}</span>
                <span className="block text-[13px] text-muted">
                  {Math.round(a.change_30d) !== 0 ? <><span className={a.change_30d < 0 ? "text-bad" : "text-good"}>{signed0(moved)}</span> in 30 days</> : a.balance_date ? `As of ${formatShort(a.balance_date)}` : "No balance yet"}
                </span>
              </span>
              <ChevronRight className="size-4 text-muted" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
