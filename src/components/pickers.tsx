"use client";

import { Command } from "cmdk";
import { Check, ChevronDown, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import { useAccounts, useCategories, useTags } from "@/lib/hooks";
import { CategoryIcon } from "./icons";
import { cn } from "./ui";

const panel = "anim-fade z-[60] w-64 overflow-hidden rounded-xl border bg-surface shadow-xl";
const item = "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm data-[selected=true]:bg-raised";
const search = "h-10 w-full border-b bg-transparent px-3 text-sm outline-none";

/** A searchable category menu around any trigger. */
export function CategoryMenu({ value, onPick, children, allowNone = true }: {
  value: string | null; onPick: (id: string | null) => void; children: ReactNode; allowNone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const categories = useCategories().filter((c) => !c.archived || c.category_id === value);
  const groups = [...new Set(categories.map((c) => c.group_name))];
  const pick = (id: string | null) => {
    setOpen(false);
    if (id !== value) onPick(id);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12} className={panel}>
          <Command label="Choose a category" defaultValue={categories.find((c) => c.category_id === value)?.name}>
            <Command.Input autoFocus placeholder="Find a category" className={search} />
            <Command.List className="scroll-quiet max-h-72 overflow-y-auto p-1.5">
              <Command.Empty className="p-4 text-center text-sm text-muted">No category matches.</Command.Empty>
              {allowNone && (
                <Command.Item value="Uncategorized" onSelect={() => pick(null)} className={item}>
                  <CategoryIcon size="sm" /> Uncategorized
                  {value === null && <Check className="ml-auto size-4 text-accent" />}
                </Command.Item>
              )}
              {groups.map((g) => (
                <Command.Group key={g} heading={g} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted">
                  {categories.filter((c) => c.group_name === g).map((c) => (
                    <Command.Item key={c.category_id} value={c.name} keywords={[g]} onSelect={() => pick(c.category_id)} className={item}>
                      <CategoryIcon icon={c.icon} color={c.color} size="sm" />
                      <span className="truncate">{c.name}</span>
                      {c.category_id === value && <Check className="ml-auto size-4 text-accent" />}
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const box = "flex h-9 w-full items-center gap-2 rounded-lg border bg-bg px-2.5 text-left text-sm transition-colors hover:border-muted/50";

export function CategoryField({ value, onChange, allowNone, placeholder = "Uncategorized", label = "Category" }: {
  value: string | null; onChange: (id: string | null) => void; allowNone?: boolean; placeholder?: string; label?: string;
}) {
  const c = useCategories().find((x) => x.category_id === value);
  return (
    <CategoryMenu value={value} onPick={onChange} allowNone={allowNone}>
      <button type="button" className={box} aria-label={`${label}: ${c?.name ?? placeholder}`}>
        {c && <CategoryIcon icon={c.icon} color={c.color} size="sm" />}
        <span className={cn("min-w-0 flex-1 truncate", !c && "text-muted")}>{c?.name ?? placeholder}</span>
        <ChevronDown className="size-4 text-muted" />
      </button>
    </CategoryMenu>
  );
}

export type Option = { value: string; label: string; hint?: string; icon?: ReactNode };

/** A filter button that opens a searchable list where several values can be picked. */
export function MultiSelect({ label, options, value, onChange }: {
  label: string; options: Option[]; value: string[]; onChange: (v: string[]) => void;
}) {
  const one = value.length === 1 ? options.find((o) => o.value === value[0])?.label : undefined;
  return (
    <Popover.Root>
      <Popover.Trigger className={cn("inline-flex h-8 max-w-56 items-center gap-1.5 rounded-lg border bg-surface px-2.5 text-[13px] font-medium text-muted hover:text-text", value.length > 0 && "border-accent/60 text-text")}>
        <span className="truncate">{one ?? label}{value.length > 1 && `: ${value.length}`}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12} className={panel}>
          <Command label={label}>
            <Command.Input autoFocus placeholder={`Find ${label.toLowerCase()}`} className={search} />
            <Command.List className="scroll-quiet max-h-72 overflow-y-auto p-1.5">
              <Command.Empty className="p-4 text-center text-sm text-muted">Nothing matches.</Command.Empty>
              {options.map((o) => {
                const on = value.includes(o.value);
                return (
                  <Command.Item key={o.value} value={`${o.label} ${o.hint ?? ""} ${o.value}`} onSelect={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])} className={item}>
                    {o.icon}
                    <span className="min-w-0 flex-1 truncate">{o.label} {o.hint && <span className="text-muted">{o.hint}</span>}</span>
                    {on && <Check className="size-4 text-accent" />}
                  </Command.Item>
                );
              })}
            </Command.List>
          </Command>
          {value.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="w-full border-t py-2 text-[13px] text-muted hover:text-text">Clear</button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Takes its name from the Field around it, or from `label` when it stands alone. */
export function AccountSelect({ value, onChange, none, kinds, className, label }: {
  value: string; onChange: (id: string) => void; none?: string; kinds?: string[]; className?: string; label?: string;
}) {
  const accounts = useAccounts().filter((a) => !kinds || kinds.includes(a.kind));
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn(box, "pr-7", className)}>
      {none !== undefined && <option value="">{none}</option>}
      {none === undefined && !value && <option value="" disabled>Choose an account</option>}
      {accounts.map((a) => (
        <option key={a.account_id} value={a.account_id}>{a.name}{a.last4 ? ` (${a.last4})` : ""}</option>
      ))}
    </select>
  );
}

export function TagInput({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const [text, setText] = useState("");
  const known = useTags().filter((t) => !value.includes(t));
  const add = (raw: string) => {
    const tag = raw.trim().replace(/,$/, "").trim();
    setText("");
    if (tag && !value.includes(tag)) onChange([...value, tag]);
  };
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border bg-bg px-2 py-1 focus-within:border-accent">
      {value.map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-md bg-raised py-0.5 pl-2 pr-1 text-[13px]">
          {t}
          <button type="button" aria-label={`Remove tag ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="rounded text-muted hover:text-text">
            <X className="size-3.5" />
          </button>
        </span>
      ))}
      <input
        aria-label="Add a tag"
        list="known-tags"
        value={text}
        placeholder={value.length ? "" : "Add tags"}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(text);
          } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => add(text)}
        className="h-6 min-w-20 flex-1 bg-transparent text-sm outline-none"
      />
      <datalist id="known-tags">{known.map((t) => <option key={t} value={t} />)}</datalist>
    </div>
  );
}
