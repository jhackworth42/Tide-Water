"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Maximize2, Tag, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { send } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { useCategories } from "@/lib/hooks";
import type { Transaction } from "@/server/transactions";
import { CategoryIcon } from "./icons";
import { CategoryMenu } from "./pickers";
import { Amount } from "./transaction";
import { Button, cn, IconButton } from "./ui";

const COLUMNS = [
  { key: "date", label: "Date", width: "72px" },
  { key: "merchant", label: "Name", width: "minmax(150px,1.5fr)" },
  { key: "amount", label: "Amount", width: "98px", right: true },
  { key: "category", label: "Category", width: "minmax(140px,1.1fr)" },
  { key: "account", label: "Account", width: "minmax(120px,1fr)" },
  { key: null, label: "Tags", width: "minmax(84px,0.8fr)" },
  { key: null, label: "Notes", width: "minmax(100px,1fr)" },
  { key: "status", label: "Status", width: "74px" },
  { key: "reviewed", label: "Reviewed", width: "80px", center: true },
  { key: "excluded", label: "Excluded", width: "80px", center: true },
] as const;
const TEMPLATE = `36px ${COLUMNS.map((c) => c.width).join(" ")} 36px`;
const MIN_WIDTH = 1080;
const ROW = 36;

type Sort = { key: string; dir: "asc" | "desc" };
const parse = (s: string): Sort[] => s.split(",").map((p) => ({ key: p.split(":")[0], dir: p.split(":")[1] as Sort["dir"] }));

export function TransactionTable({ items, sort, onSort, onOpen, onEdit, selected, onSelect }: {
  items: Transaction[]; sort: string; onSort: (s: string) => void; onOpen: (id: string) => void;
  onEdit: (id: string, changes: Partial<Transaction>) => Promise<unknown>;
  selected: Set<string>; onSelect: (s: Set<string>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<number | null>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- rows re-render through the virtualizer itself
  const rows = useVirtualizer({ count: items.length, getScrollElement: () => box.current, estimateSize: () => ROW, overscan: 12 });
  const sorts = parse(sort);
  const categories = new Map(useCategories().map((c) => [c.category_id, c]));

  const sortBy = (key: string, add: boolean) => {
    const at = sorts.findIndex((s) => s.key === key);
    const first: Sort["dir"] = key === "date" || key === "amount" ? "desc" : "asc";
    const flipped: Sort = { key, dir: at >= 0 ? (sorts[at].dir === "asc" ? "desc" : "asc") : first };
    const next = add ? (at >= 0 ? sorts.map((s, i) => (i === at ? flipped : s)) : [...sorts, flipped]) : [flipped];
    onSort(next.map((s) => `${s.key}:${s.dir}`).join(","));
  };
  const toggle = (i: number, range: boolean) => {
    const next = new Set(selected);
    const on = !next.has(items[i].transaction_id);
    const from = range && last.current !== null ? Math.min(last.current, i) : i;
    const to = range && last.current !== null ? Math.max(last.current, i) : i;
    for (let n = from; n <= to; n++) {
      if (on) next.add(items[n].transaction_id);
      else next.delete(items[n].transaction_id);
    }
    last.current = i;
    onSelect(next);
  };
  /** Moves to the same column a row up or down, the way a spreadsheet does. */
  const jump = (row: number, column: string) => {
    rows.scrollToIndex(Math.max(0, Math.min(items.length - 1, row)));
    requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>(`[data-cell="${row}:${column}"]`)?.focus());
  };
  const text = (t: Transaction, i: number, column: "merchant" | "tags" | "notes", value: string, save: (v: string) => Partial<Transaction> | null) => (
    <input
      key={`${column}:${value}`}
      data-cell={`${i}:${column}`}
      aria-label={`${column === "merchant" ? "Name" : column === "tags" ? "Tags" : "Notes"} for ${t.merchant}`}
      defaultValue={value}
      className="h-full w-full min-w-0 truncate rounded bg-transparent px-2 text-[13px]! outline-none hover:bg-raised focus:bg-bg focus:ring-1 focus:ring-accent"
      onBlur={(e) => {
        const next = e.target.value.trim();
        if (next === value) return;
        const changes = save(next);
        if (changes) void onEdit(t.transaction_id, changes);
        else e.target.value = value;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        } else if (e.key === "Enter" || e.key === "ArrowDown") {
          e.preventDefault();
          jump(i + 1, column);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          jump(i - 1, column);
        }
      }}
    />
  );
  const all = items.length > 0 && items.every((t) => selected.has(t.transaction_id));

  return (
    <div ref={box} role="grid" aria-rowcount={items.length} aria-label="Transactions" className="scroll-quiet h-[calc(100dvh-19rem)] min-h-96 overflow-auto rounded-xl border bg-surface text-[13px] md:h-[calc(100dvh-15rem)]">
      <div style={{ minWidth: MIN_WIDTH }}>
        <div role="row" className="sticky top-0 z-10 grid items-center border-b bg-surface font-medium text-muted" style={{ gridTemplateColumns: TEMPLATE, height: ROW }}>
          <span className="flex justify-center">
            <input type="checkbox" aria-label="Select all loaded" checked={all} onChange={() => onSelect(all ? new Set() : new Set(items.map((t) => t.transaction_id)))} className="size-4 accent-(--accent)" />
          </span>
          {COLUMNS.map((c) => {
            const at = sorts.findIndex((s) => s.key === c.key);
            const Arrow = at >= 0 && sorts[at].dir === "asc" ? ArrowUp : ArrowDown;
            return (
              <span key={c.label} role="columnheader" aria-sort={at < 0 ? undefined : sorts[at].dir === "asc" ? "ascending" : "descending"}
                className={cn("flex items-center px-2", "right" in c && "justify-end", "center" in c && "justify-center")}>
                {c.key ? (
                  <button type="button" title="Click to sort. Shift-click to add a second sort." onClick={(e) => sortBy(c.key!, e.shiftKey)} className={cn("inline-flex items-center gap-1 rounded hover:text-text", at >= 0 && "text-text")}>
                    {c.label}
                    {at >= 0 && <Arrow className="size-3.5" />}
                    {at >= 0 && sorts.length > 1 && <span className="text-[11px] text-accent">{at + 1}</span>}
                  </button>
                ) : c.label}
              </span>
            );
          })}
        </div>
        <div style={{ height: rows.getTotalSize(), position: "relative" }}>
          {rows.getVirtualItems().map(({ index: i, start }) => {
            const t = items[i];
            const c = categories.get(t.category_id ?? "");
            const on = selected.has(t.transaction_id);
            return (
              <div key={t.transaction_id} role="row" aria-rowindex={i + 1} aria-selected={on}
                className={cn("absolute inset-x-0 grid items-center border-b", on ? "bg-accent/10" : "hover:bg-raised/40", t.excluded && "text-muted")}
                style={{ gridTemplateColumns: TEMPLATE, height: ROW, transform: `translateY(${start}px)` }}>
                <span className="flex justify-center">
                  <input type="checkbox" aria-label={`Select ${t.merchant}`} checked={on} onChange={(e) => toggle(i, (e.nativeEvent as MouseEvent).shiftKey)} className="size-4 accent-(--accent)" />
                </span>
                <span className="px-2 text-muted" title={t.txn_date}>{formatShort(t.txn_date)}</span>
                {text(t, i, "merchant", t.merchant, (v) => (v ? { merchant: v } : null))}
                <Amount value={t.amount} className={cn("px-2 text-right font-medium", t.excluded && "line-through")} />
                {t.splits.length > 0 ? (
                  <button type="button" onClick={() => onOpen(t.transaction_id)} className="h-full truncate rounded px-2 text-left hover:bg-raised">Split {t.splits.length} ways</button>
                ) : (
                  <CategoryMenu value={t.category_id} onPick={(category_id) => onEdit(t.transaction_id, { category_id })}>
                    <button type="button" className="flex h-full min-w-0 items-center gap-2 rounded px-2 text-left hover:bg-raised">
                      <CategoryIcon icon={c?.icon} color={c?.color} size="sm" />
                      <span className={cn("truncate", !c && "text-warn")}>{c?.name ?? "Uncategorized"}</span>
                    </button>
                  </CategoryMenu>
                )}
                <span className="truncate px-2 text-muted" title={t.institution ?? undefined}>{t.account_name ?? t.account_id}</span>
                {text(t, i, "tags", t.tags.join(", "), (v) => ({ tags: [...new Set(v.split(",").map((x) => x.trim()).filter(Boolean))] }))}
                {text(t, i, "notes", t.notes ?? "", (v) => ({ notes: v || null }))}
                <span className={cn("px-2", t.status === "pending" ? "text-warn" : "text-muted")}>{t.status === "pending" ? "Pending" : "Posted"}</span>
                <span className="flex justify-center"><input type="checkbox" aria-label={`Reviewed: ${t.merchant}`} checked={t.reviewed} onChange={() => onEdit(t.transaction_id, { reviewed: !t.reviewed })} className="size-4 accent-(--accent)" /></span>
                <span className="flex justify-center"><input type="checkbox" aria-label={`Exclude from budget: ${t.merchant}`} checked={t.excluded} onChange={() => onEdit(t.transaction_id, { excluded: !t.excluded })} className="size-4 accent-(--accent)" /></span>
                <IconButton label={`Open ${t.merchant}`} className="size-8" onClick={() => onOpen(t.transaction_id)}><Maximize2 className="size-3.5" /></IconButton>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function BulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const [tagging, setTagging] = useState(false);
  const [sure, setSure] = useState(false);
  if (ids.length === 0) return null;
  const count = `${ids.length.toLocaleString()} ${ids.length === 1 ? "transaction" : "transactions"}`;
  const change = async (changes: object) => {
    if (await send("POST", "/transactions/bulk", { transaction_ids: ids, changes }, `${count} updated`)) setTagging(false);
  };
  return (
    <div role="region" aria-label="Bulk edit" className="anim-sheet fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 mx-auto flex w-fit max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-2 rounded-2xl border bg-raised p-2 shadow-2xl md:bottom-6">
      <span className="px-2 text-sm font-medium">{ids.length.toLocaleString()} selected</span>
      <CategoryMenu value={null} onPick={(category_id) => category_id && change({ category_id })} allowNone={false}>
        <Button size="sm">Set category</Button>
      </CategoryMenu>
      {tagging ? (
        <form onSubmit={(e) => {
          e.preventDefault();
          const tag = new FormData(e.currentTarget).get("tag")?.toString().trim();
          if (tag) void change({ add_tags: [tag] });
        }}>
          <input name="tag" autoFocus aria-label="Tag to add" placeholder="Tag, then Enter" onBlur={() => setTagging(false)} className="h-8 w-32 rounded-lg border bg-bg px-2 text-[13px] outline-none focus:border-accent" />
        </form>
      ) : (
        <Button size="sm" onClick={() => setTagging(true)}><Tag className="size-3.5" /> Add tag</Button>
      )}
      <Button size="sm" onClick={() => change({ reviewed: true })}>Mark reviewed</Button>
      <Button size="sm" onClick={() => change({ excluded: true })}>Exclude</Button>
      <Button size="sm" onClick={() => change({ excluded: false })}>Include</Button>
      {sure ? (
        <Button size="sm" tone="danger" onClick={async () => {
          if (await send("POST", "/transactions/bulk-delete", { transaction_ids: ids }, `${count} deleted`)) onDone();
          setSure(false);
        }}>Delete {ids.length.toLocaleString()} for good</Button>
      ) : (
        <IconButton label="Delete selected" className="size-8" onClick={() => setSure(true)}><Trash2 className="size-4" /></IconButton>
      )}
      <IconButton label="Clear selection" className="size-8" onClick={() => { setSure(false); onDone(); }}><X className="size-4" /></IconButton>
    </div>
  );
}
