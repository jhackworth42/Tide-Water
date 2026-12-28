"use client";

import { clsx, type ClassValue } from "clsx";
import { Dialog as RadixDialog, Switch as RadixSwitch } from "radix-ui";
import { LoaderCircle, X } from "lucide-react";
import { useId, type ComponentProps, type ReactNode } from "react";
import { twMerge } from "tailwind-merge";
import type { RequestError } from "@/lib/api";

export const cn = (...v: ClassValue[]) => twMerge(clsx(v));

export function Card({ className, ...p }: ComponentProps<"section">) {
  return <section className={cn("rounded-2xl border bg-surface p-4 sm:p-5", className)} {...p} />;
}

export function CardHead({ title, sub, action }: { title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

type ButtonProps = ComponentProps<"button"> & { tone?: "accent" | "plain" | "quiet" | "danger"; size?: "sm" | "md"; busy?: boolean };
export function Button({ tone = "plain", size = "md", busy, className, children, disabled, ...p }: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "h-8 px-2.5 text-[13px]" : "h-9 px-3.5 text-sm",
        tone === "accent" && "bg-accent text-on-accent hover:opacity-90",
        tone === "plain" && "border bg-surface hover:bg-raised",
        tone === "quiet" && "text-muted hover:bg-raised hover:text-text",
        tone === "danger" && "border border-bad/40 text-bad hover:bg-bad/10",
        className,
      )}
      {...p}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({ label, className, ...p }: ComponentProps<"button"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-text disabled:opacity-40", className)}
      {...p}
    />
  );
}

const field = "h-9 w-full min-w-0 rounded-lg border bg-bg px-3 text-sm outline-none transition-colors hover:border-muted/50 focus:border-accent";
export const Input = ({ className, ...p }: ComponentProps<"input">) => <input className={cn(field, className)} {...p} />;
export const Select = ({ className, ...p }: ComponentProps<"select">) => <select className={cn(field, "pr-7", className)} {...p} />;
export const Textarea = ({ className, ...p }: ComponentProps<"textarea">) => (
  <textarea className={cn(field, "h-auto min-h-20 py-2", className)} {...p} />
);

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1 block text-[13px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <label htmlFor={id} className="min-w-0 cursor-pointer text-sm">
        {label}
        {hint && <span className="mt-0.5 block text-[13px] text-muted">{hint}</span>}
      </label>
      <RadixSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        className="relative mt-0.5 h-6 w-10 shrink-0 rounded-full border bg-raised transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent"
      >
        <RadixSwitch.Thumb className="block size-4.5 translate-x-0.5 rounded-full bg-muted transition-transform data-[state=checked]:translate-x-4.5 data-[state=checked]:bg-on-accent" />
      </RadixSwitch.Root>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, className }: {
  value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; label: string; className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-lg border bg-bg p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.title}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted transition-colors hover:text-text",
            o.value === value && "bg-raised text-text",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = "plain", className, ...p }: ComponentProps<"span"> & { tone?: "plain" | "good" | "bad" | "warn" | "accent" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium",
        tone === "plain" && "bg-raised text-muted",
        tone === "good" && "bg-good/12 text-good",
        tone === "bad" && "bg-bad/12 text-bad",
        tone === "warn" && "bg-warn/14 text-warn",
        tone === "accent" && "bg-accent/14 text-accent",
        className,
      )}
      {...p}
    />
  );
}

export function Progress({ value, color, mark, label, className }: { value: number; color?: string; mark?: number; label: string; className?: string }) {
  const over = value > 1;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("relative h-2 rounded-full bg-raised", className)}
    >
      <div
        className="h-full rounded-full transition-[width] duration-300"
        style={{ width: `${Math.min(100, Math.max(0, value * 100))}%`, background: over ? "var(--bad)" : (color ?? "var(--accent)") }}
      />
      {mark !== undefined && mark > 0 && mark < 1 && (
        <div className="absolute -inset-y-1 w-0.5 rounded bg-text" style={{ left: `${mark * 100}%` }} />
      )}
    </div>
  );
}

/** A centered dialog on wide screens and a bottom sheet on phones. */
export function Modal({ open, onClose, title, description, children, wide }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; wide?: boolean;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="anim-fade fixed inset-0 z-40 bg-black/55" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className={cn(
            "anim-sheet scroll-quiet fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-2xl border bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]",
            "md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:max-h-[86dvh] md:w-full md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl",
            wide ? "md:max-w-2xl" : "md:max-w-md",
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <RadixDialog.Title className="text-lg font-semibold">{title}</RadixDialog.Title>
              {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
            </div>
            <RadixDialog.Close asChild>
              <IconButton label="Close" className="-mr-2 -mt-1">
                <X className="size-5" />
              </IconButton>
            </RadixDialog.Close>
          </div>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <p className="max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => (
  <div aria-hidden className={cn("animate-pulse rounded-2xl bg-surface", className)} />
);

export function Loading({ error, retry, rows = 3 }: { error?: RequestError; retry?: () => void; rows?: number }) {
  if (error) {
    return (
      <Card>
        <Empty title="This didn't load" action={retry && <Button onClick={retry}>Try again</Button>}>
          {error.message}
        </Empty>
      </Card>
    );
  }
  return (
    <div className="space-y-4" role="status" aria-label="Loading">
      <Skeleton className="h-56" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-24" />
      ))}
    </div>
  );
}
