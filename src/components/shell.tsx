"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { Ellipsis, Moon, Search, Sun } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { send, useApi } from "@/lib/api";
import { useSettings, type DataStatus } from "@/lib/hooks";
import { CommandPalette } from "./command-palette";
import { NAV } from "./nav";
import { Button, cn, Empty, IconButton, Modal } from "./ui";

const TABS = [NAV[0], NAV[1], NAV[2], NAV[4]];

const active = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

export function ThemeButton() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <IconButton label="Switch between light and dark" onClick={() => setTheme(resolvedTheme === "light" ? "dark" : "light")}>
      <Sun className="size-4.5 dark:hidden" />
      <Moon className="hidden size-4.5 dark:block" />
    </IconButton>
  );
}

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon.svg" alt="" className="size-7 rounded-lg" />
      Tidewater
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [palette, setPalette] = useState(false);
  const [more, setMore] = useState(false);
  const { data: settings, error } = useSettings();
  const { data: status } = useApi<DataStatus>(settings ? "/data" : null);
  const { data: review } = useApi<{ total: number }>(settings ? "/transactions?reviewed=false&limit=1" : null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Months and due dates follow the owner's clock, not the server's.
  const missingZone = settings !== undefined && settings.timezone === null;
  useEffect(() => {
    if (missingZone) void send("PATCH", "/settings", { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  }, [missingZone]);

  if (error && (error.status === 403 || error.status === 401 || error.code === "signed_out")) {
    return (
      <main className="flex min-h-dvh items-center justify-center">
        <Empty title={error.status === 403 ? "This ledger is private" : "You're signed out"} action={<Button onClick={() => window.location.reload()}>Reload</Button>}>
          {error.message}
        </Empty>
      </main>
    );
  }

  return (
    <div className="md:flex">
      <a href="#main" className="sr-only z-50 rounded-lg bg-accent px-3 py-2 text-on-accent focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>
      <aside className="scroll-quiet sticky top-0 hidden h-dvh w-60 shrink-0 flex-col overflow-y-auto border-r px-3 py-5 md:flex">
        <div className="px-2">
          <Logo />
        </div>
        <button
          type="button"
          onClick={() => setPalette(true)}
          className="mt-5 flex h-9 items-center gap-2 rounded-lg border bg-surface px-3 text-sm text-muted transition-colors hover:text-text"
        >
          <Search className="size-4" /> Search
          <kbd className="ml-auto rounded border px-1.5 font-sans text-[11px]">⌘K</kbd>
        </button>
        <nav aria-label="Main" className="mt-4 flex flex-col gap-0.5">
          {NAV.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={active(path, href) ? "page" : undefined}
              className={cn(
                "flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-surface hover:text-text",
                active(path, href) && "bg-raised text-text hover:bg-raised",
              )}
            >
              <Icon className={cn("size-4.5", active(path, href) && "text-accent")} />
              {label}
              {href === "/transactions" && !!review?.total && (
                <span className="ml-auto text-xs text-accent" title={`${review.total} to review`}>{review.total}</span>
              )}
            </Link>
          ))}
        </nav>
        <div className="mt-auto flex items-center justify-between gap-2 px-2 pt-6">
          <span className="truncate text-sm text-muted">{settings?.viewer || "Signed in"}</span>
          <ThemeButton />
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="sticky top-0 z-30 flex items-center justify-between border-b bg-bg/95 px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur md:hidden">
          <Logo />
          <div className="flex">
            <IconButton label="Search" onClick={() => setPalette(true)}>
              <Search className="size-5" />
            </IconButton>
            <ThemeButton />
          </div>
        </div>
        {status?.has_sample && (
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 border-b bg-warn/10 px-4 py-2 text-center text-[13px]">
            <span>
              <strong className="font-semibold text-warn">Sample data.</strong> These accounts and transactions are invented.
            </span>
            <Link href="/settings?tab=data" className="font-medium underline underline-offset-2">Clear it when you&apos;re ready</Link>
          </div>
        )}
        <main id="main" className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 md:px-8 md:pb-14 md:pt-8">{children}</main>
      </div>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex border-t bg-surface/97 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {TABS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={active(path, href) ? "page" : undefined}
            className={cn("relative flex h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted", active(path, href) && "text-accent")}
          >
            <Icon className="size-5" />
            {label}
            {href === "/transactions" && !!review?.total && <span className="absolute right-[calc(50%-18px)] top-2 size-2 rounded-full bg-accent" />}
          </Link>
        ))}
        <button
          type="button"
          onClick={() => setMore(true)}
          className={cn("flex h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted", !TABS.some((t) => active(path, t.href)) && "text-accent")}
        >
          <Ellipsis className="size-5" />
          More
        </button>
      </nav>

      <Modal open={more} onClose={() => setMore(false)} title="More">
        <nav aria-label="More" className="grid grid-cols-2 gap-2">
          {NAV.filter((n) => !TABS.includes(n)).map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} onClick={() => setMore(false)} className="flex items-center gap-3 rounded-xl border p-3.5 text-sm font-medium">
              <Icon className="size-5 text-accent" />
              {label}
            </Link>
          ))}
        </nav>
      </Modal>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
