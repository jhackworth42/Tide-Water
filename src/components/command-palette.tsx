"use client";

import { Command } from "cmdk";
import { MessageCircleQuestion, Moon, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Dialog } from "radix-ui";
import { useDeferredValue, useState } from "react";
import { qs, useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { money } from "@/lib/format";
import { useAccounts, useCategories } from "@/lib/hooks";
import type { Transaction } from "@/server/transactions";
import { CategoryIcon } from "./icons";
import { NAV } from "./nav";

const row = "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm data-[selected=true]:bg-raised";
const group = "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted";

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-fade fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content aria-describedby={undefined} className="anim-fade fixed inset-x-3 top-[10dvh] z-50 mx-auto max-w-xl overflow-hidden rounded-2xl border bg-surface shadow-2xl">
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <Results onClose={onClose} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Results({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [text, setText] = useState("");
  const search = useDeferredValue(text.trim());
  const accounts = useAccounts();
  const categories = useCategories();
  const { data } = useApi<{ items: Transaction[]; total: number }>(search.length > 1 ? `/transactions${qs({ search, limit: 6 })}` : null);
  const go = (href: string) => {
    onClose();
    router.push(href);
  };
  const q = search.toLowerCase();
  const hit = (...s: (string | null)[]) => s.some((x) => x?.toLowerCase().includes(q));
  const pages = NAV.filter((n) => hit(n.label));
  const found = q ? accounts.filter((a) => hit(a.name, a.institution, a.last4)).slice(0, 5) : [];
  const cats = q ? categories.filter((c) => hit(c.name)).slice(0, 5) : [];
  const txns = q.length > 1 ? (data?.items ?? []) : [];

  // Results arrive late, so the highlighted row can vanish. Fall back to the first one, or Enter does nothing.
  const [picked, setPicked] = useState("");
  const rows = [
    ...pages.map((n) => `page ${n.href}`), ...found.map((a) => `account ${a.account_id}`), ...cats.map((c) => `category ${c.category_id}`),
    ...txns.map((t) => `txn ${t.transaction_id}`), "all transactions", "ask", "theme",
  ];
  const first = rows[0] === "all transactions" && q.length > 2 ? "ask" : rows[0];

  return (
    <Command shouldFilter={false} label="Search" value={rows.includes(picked) ? picked : first} onValueChange={setPicked}>
      <div className="flex items-center gap-3 border-b px-4">
        <Search className="size-4.5 text-muted" />
        <Command.Input autoFocus value={text} onValueChange={(t) => { setText(t); setPicked(""); }} placeholder="Search, jump to a page, or ask a question" className="h-13 flex-1 bg-transparent text-[15px] outline-none" />
      </div>
      <Command.List className="scroll-quiet max-h-[60dvh] overflow-y-auto p-2">
        <Command.Empty className="px-3 py-8 text-center text-sm text-muted">Nothing matches.</Command.Empty>
        {pages.length > 0 && (
          <Command.Group heading="Pages" className={group}>
            {pages.map(({ href, label, icon: Icon }) => (
              <Command.Item key={href} value={`page ${href}`} onSelect={() => go(href)} className={row}>
                <Icon className="size-4.5 text-muted" /> {label}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {found.length > 0 && (
          <Command.Group heading="Accounts" className={group}>
            {found.map((a) => (
              <Command.Item key={a.account_id} value={`account ${a.account_id}`} onSelect={() => go(`/accounts/${encodeURIComponent(a.account_id)}`)} className={row}>
                <span className="min-w-0 flex-1 truncate">{a.name} <span className="text-muted">{a.institution}</span></span>
                {money(a.balance)}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {cats.length > 0 && (
          <Command.Group heading="Categories" className={group}>
            {cats.map((c) => (
              <Command.Item key={c.category_id} value={`category ${c.category_id}`} onSelect={() => go(`/transactions?category_id=${c.category_id}`)} className={row}>
                <CategoryIcon icon={c.icon} color={c.color} size="sm" /> {c.name}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {txns.length > 0 && (
          <Command.Group heading="Transactions" className={group}>
            {txns.map((t) => (
              <Command.Item key={t.transaction_id} value={`txn ${t.transaction_id}`} onSelect={() => go(`/transactions${qs({ search: t.merchant, open: t.transaction_id })}`)} className={row}>
                <span className="min-w-0 flex-1 truncate">{t.merchant} <span className="text-muted">{formatShort(t.txn_date)}</span></span>
                {money(t.amount)}
              </Command.Item>
            ))}
            {(data?.total ?? 0) > txns.length && (
              <Command.Item value="all transactions" onSelect={() => go(`/transactions${qs({ search })}`)} className={`${row} text-accent`}>
                See all {data?.total} matches
              </Command.Item>
            )}
          </Command.Group>
        )}
        <Command.Group heading="Actions" className={group}>
          {q.length > 2 && (
            <Command.Item value="ask" onSelect={() => go(`/insights${qs({ q: text.trim() })}`)} className={row}>
              <MessageCircleQuestion className="size-4.5 text-muted" /> Ask: “{text.trim()}”
            </Command.Item>
          )}
          {(!q || hit("Switch theme light dark mode")) && (
            <Command.Item value="theme" onSelect={() => setTheme(resolvedTheme === "light" ? "dark" : "light")} className={row}>
              <Moon className="size-4.5 text-muted" /> Switch to {resolvedTheme === "light" ? "dark" : "light"} mode
            </Command.Item>
          )}
        </Command.Group>
      </Command.List>
    </Command>
  );
}
