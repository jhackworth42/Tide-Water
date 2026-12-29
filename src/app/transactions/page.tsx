"use client";

import { Download, LayoutList, Plus, SlidersHorizontal, Table2, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { CategoryIcon } from "@/components/icons";
import { MultiSelect } from "@/components/pickers";
import { NewTransactionModal, TransactionModal, TransactionRow, patchTransaction } from "@/components/transaction";
import { BulkBar, TransactionTable } from "@/components/transaction-table";
import { Button, Card, cn, Empty, Field, Input, Loading, PageHead, Segmented, Select } from "@/components/ui";
import { qs, type RequestError } from "@/lib/api";
import { addDays, addMonths, formatWeekday, monthEnd, monthStart } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import { groupBy } from "@/lib/group";
import { useAccounts, useCategories, useQuery, useStored, useTags, useToday } from "@/lib/hooks";
import type { Transaction } from "@/server/transactions";

type Page = { items: Transaction[]; total: number; money_in: number; money_out: number; spending_out: number };
const FILTERS = ["search", "account_id", "category_id", "from", "to", "min_amount", "max_amount", "status", "recurring", "reimbursable", "reviewed", "excluded", "tag", "kind"];

/** Loads several pages as one list under a single key, so edits refresh all of it together. */
async function loadPages(key: string): Promise<Page> {
  const [, pages, size, query] = key.match(/^pages:(\d+):(\d+):(.*)$/)!;
  const parts = await Promise.all(
    Array.from({ length: Number(pages) }, async (_, i) => {
      const res = await fetch(`/api/v1/transactions?${query}&limit=${size}&offset=${i * Number(size)}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error.message);
      return body as Page;
    }),
  );
  return { ...parts[0], items: parts.flatMap((p) => p.items) };
}

export default function TransactionsPage() {
  const [params, setQuery] = useQuery();
  const [view, setView] = useStored<"list" | "table">("transactions-view", "list");
  const [pages, setPages] = useState(1);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const filters = Object.fromEntries(FILTERS.map((k) => [k, params.get(k)]));
  const sort = view === "table" ? (params.get("sort") ?? "date:desc") : "date:desc";
  const query = qs({ ...filters, sort }).slice(1);
  const [lastQuery, setLastQuery] = useState(query);
  if (query !== lastQuery) {
    setLastQuery(query);
    setPages(1);
    setSelected(new Set());
  }
  const { data, error, mutate } = useSWR<Page, RequestError>(`pages:${pages}:${view === "table" ? 250 : 100}:${query}`, loadPages, { keepPreviousData: true });
  const filtered = FILTERS.some((k) => params.get(k));
  const reviewing = params.get("reviewed") === "false";

  const edit = (id: string, changes: Partial<Transaction>) => {
    if (data) void mutate({ ...data, items: data.items.map((t) => (t.transaction_id === id ? { ...t, ...changes } : t)) }, { revalidate: false });
    return patchTransaction(id, changes);
  };
  const linked = params.get("open");
  const [seen, setSeen] = useState(linked);
  const [shown, setShown] = useState(linked);
  if (linked !== seen) {
    setSeen(linked);
    setShown(linked);
  }
  // The address bar updates a moment later, so the dialog doesn't wait for it.
  const open = (id: string | null) => {
    setShown(id);
    setQuery({ open: id });
  };

  return (
    <>
      <PageHead title="Transactions" sub={data && `${data.total.toLocaleString()} ${filtered ? "matching" : "in all"}: ${money0(data.money_in)} in, ${money0(data.spending_out ?? data.money_out)} spent, transfers left out`}>
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: "list", title: "List", label: <><LayoutList className="size-4" /> <span className="hidden sm:inline">List</span></> },
            { value: "table", title: "Table", label: <><Table2 className="size-4" /> <span className="hidden sm:inline">Table</span></> },
          ]}
        />
        <a href={`/api/v1/transactions/export.csv?${query}`} download className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-surface px-3 text-sm font-medium hover:bg-raised">
          <Download className="size-4" /> CSV
        </a>
        <Button tone="accent" onClick={() => setAdding(true)}><Plus className="size-4" /> Add</Button>
      </PageHead>

      <Filters params={params} setQuery={setQuery} filtered={filtered} reviewing={reviewing} />

      {!data ? (
        <Loading error={error} retry={() => mutate()} />
      ) : data.items.length === 0 ? (
        <Card>
          {reviewing ? (
            <Empty title="You're all caught up" action={<Button onClick={() => setQuery({ reviewed: null })}>See every transaction</Button>}>Nothing needs review.</Empty>
          ) : filtered ? (
            <Empty title="No transactions match" action={<Button onClick={() => setQuery(Object.fromEntries(FILTERS.map((k) => [k, null])))}>Clear filters</Button>}>Try a wider date range or fewer filters.</Empty>
          ) : (
            <Empty title="No transactions yet" action={<Button tone="accent" onClick={() => setAdding(true)}>Add a transaction</Button>}>Add one by hand, import a CSV in Settings, or push them through the API.</Empty>
          )}
        </Card>
      ) : view === "list" ? (
        <DailyList items={data.items} onOpen={open} />
      ) : (
        <TransactionTable items={data.items} sort={sort} onSort={(s) => setQuery({ sort: s })} onOpen={open} onEdit={edit} selected={selected} onSelect={setSelected} />
      )}
      {data && data.items.length < data.total && (
        <div className="mt-4 text-center">
          <Button onClick={() => setPages(pages + 1)}>Load more ({(data.total - data.items.length).toLocaleString()} left)</Button>
        </div>
      )}
      <BulkBar ids={[...selected]} onDone={() => setSelected(new Set())} />
      <TransactionModal id={shown} onClose={() => open(null)} />
      <NewTransactionModal open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function DailyList({ items, onOpen }: { items: Transaction[]; onOpen: (id: string) => void }) {
  const days = useMemo(() => [...groupBy(items, (t) => t.txn_date)], [items]);
  return (
    <div className="space-y-5">
      {days.map(([date, list]) => {
        const spent = -list.filter((t) => t.amount < 0 && !t.excluded && t.category_kind !== "transfer").reduce((s, t) => s + t.amount, 0);
        return (
          <section key={date} aria-label={formatWeekday(date)}>
            <div className="mb-1.5 flex justify-between px-1 text-[13px] text-muted">
              <h2 className="font-medium">{formatWeekday(date)}</h2>
              {spent > 0 && <span>{money(spent)} out</span>}
            </div>
            <ul className="overflow-hidden rounded-2xl border bg-surface">
              {list.map((t) => <TransactionRow key={t.transaction_id} t={t} onOpen={onOpen} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Filters({ params, setQuery, filtered, reviewing }: {
  params: URLSearchParams; setQuery: (c: Record<string, string | null>) => void; filtered: boolean; reviewing: boolean;
}) {
  const accounts = useAccounts();
  const categories = useCategories();
  const list = (k: string) => (params.get(k) ? params.get(k)!.split(",") : []);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <SearchBox value={params.get("search") ?? ""} onChange={(search) => setQuery({ search })} />
      <button
        type="button"
        aria-pressed={reviewing}
        onClick={() => setQuery({ reviewed: reviewing ? null : "false" })}
        className={cn("h-8 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", reviewing && "border-accent bg-accent/12 text-text")}
      >
        Needs review
      </button>
      <button
        type="button"
        aria-pressed={params.get("kind") === "expense"}
        onClick={() => setQuery({ kind: params.get("kind") === "expense" ? null : "expense" })}
        className={cn("h-8 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", params.get("kind") === "expense" && "border-accent bg-accent/12 text-text")}
      >
        Spending
      </button>
      <button
        type="button"
        aria-pressed={params.get("reimbursable") === "true"}
        onClick={() => setQuery({ reimbursable: params.get("reimbursable") === "true" ? null : "true" })}
        className={cn("h-8 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", params.get("reimbursable") === "true" && "border-accent bg-accent/12 text-text")}
      >
        Reimbursable
      </button>
      <button
        type="button"
        aria-pressed={params.get("reviewed") === "true"}
        onClick={() => setQuery({ reviewed: params.get("reviewed") === "true" ? null : "true" })}
        className={cn("h-8 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", params.get("reviewed") === "true" && "border-accent bg-accent/12 text-text")}
      >
        Reviewed
      </button>
      <DateFilter from={params.get("from") ?? ""} to={params.get("to") ?? ""} onChange={(from, to) => setQuery({ from, to })} />
      <MultiSelect label="Accounts" value={list("account_id")} onChange={(v) => setQuery({ account_id: v.join(",") })}
        options={accounts.map((a) => ({ value: a.account_id, label: a.name, hint: a.last4 ?? undefined }))} />
      <MultiSelect label="Categories" value={list("category_id")} onChange={(v) => setQuery({ category_id: v.join(",") })}
        options={[{ value: "none", label: "Uncategorized", icon: <CategoryIcon size="sm" /> }, ...categories.map((c) => ({ value: c.category_id, label: c.name, icon: <CategoryIcon icon={c.icon} color={c.color} size="sm" /> }))]} />
      <MoreFilters params={params} setQuery={setQuery} />
      {filtered && (
        <Button size="sm" tone="quiet" onClick={() => setQuery(Object.fromEntries(FILTERS.map((k) => [k, null])))}>
          <X className="size-3.5" /> Clear
        </Button>
      )}
    </div>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setText(value);
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Input
      type="search"
      aria-label="Search transactions"
      placeholder="Search"
      value={text}
      className="h-8 w-full bg-surface sm:w-56"
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setSeen(next);
          onChange(next);
        }, 250);
      }}
    />
  );
}

function DateFilter({ from, to, onChange }: { from: string; to: string; onChange: (from: string | null, to: string | null) => void }) {
  const today = useToday();
  const [custom, setCustom] = useState(false);
  if (!today) return null;
  const start = monthStart(today);
  const presets: [string, string, string][] = [
    ["This month", start, monthEnd(today)],
    ["Last month", addMonths(start, -1), addDays(start, -1)],
    ["Last 90 days", addDays(today, -89), today],
    ["This year", `${today.slice(0, 4)}-01-01`, today],
  ];
  const match = presets.find(([, f, t]) => f === from && (t === to || (f === start && to === today)));
  const value = custom ? "custom" : !from && !to ? "" : (match?.[0] ?? "custom");
  return (
    <>
      <Select aria-label="Dates" value={value} className="h-8 w-auto bg-surface text-[13px] font-medium" onChange={(e) => {
        const p = presets.find(([label]) => label === e.target.value);
        setCustom(e.target.value === "custom");
        if (p) onChange(p[1], p[2]);
        else if (e.target.value === "") onChange(null, null);
      }}>
        <option value="">Any date</option>
        {presets.map(([label]) => <option key={label}>{label}</option>)}
        <option value="custom">Custom dates</option>
      </Select>
      {value === "custom" && (
        <span className="flex items-center gap-1.5 text-[13px] text-muted">
          <Input type="date" aria-label="From" value={from} max={to || undefined} onChange={(e) => onChange(e.target.value, to)} className="h-8 w-36 bg-surface" />
          to
          <Input type="date" aria-label="To" value={to} min={from || undefined} onChange={(e) => onChange(from, e.target.value)} className="h-8 w-36 bg-surface" />
        </span>
      )}
    </>
  );
}

function MoreFilters({ params, setQuery }: { params: URLSearchParams; setQuery: (c: Record<string, string | null>) => void }) {
  const tags = useTags();
  const keys = ["min_amount", "max_amount", "status", "recurring", "excluded", "tag", "kind"];
  const count = keys.filter((k) => params.get(k)).length;
  const pick = (key: string, label: string, options: [string, string][]) => (
    <Field label={label}>
      <Select value={params.get(key) ?? ""} onChange={(e) => setQuery({ [key]: e.target.value })}>
        <option value="">Any</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </Field>
  );
  const amount = (key: string, label: string) => (
    <Field label={label}>
      <Input inputMode="decimal" defaultValue={params.get(key) ?? ""} placeholder="Any" onBlur={(e) => setQuery({ [key]: e.target.value.replace(/[^\d.]/g, "") })}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
    </Field>
  );
  return (
    <Popover.Root>
      <Popover.Trigger className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", count > 0 && "border-accent/60 text-text")}>
        <SlidersHorizontal className="size-3.5" /> More{count > 0 && `: ${count}`}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12} className="anim-fade z-40 grid w-80 grid-cols-2 gap-3 rounded-xl border bg-surface p-4 shadow-xl">
          {amount("min_amount", "Smallest amount")}
          {amount("max_amount", "Largest amount")}
          {pick("kind", "Type", [["expense", "Spending"], ["income", "Income"], ["transfer", "Transfers"]])}
          {pick("status", "Status", [["posted", "Posted"], ["pending", "Pending"]])}
          {pick("recurring", "Recurring", [["true", "Recurring only"], ["false", "One-off only"]])}
          {pick("excluded", "Budget", [["false", "Counted"], ["true", "Excluded"]])}
          {tags.length > 0 && pick("tag", "Tag", tags.map((t) => [t, t]))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
