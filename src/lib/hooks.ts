"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useSyncExternalStore } from "react";
import { useApi } from "./api";
import type { Account } from "@/server/accounts";
import type { Category } from "@/server/categories";

export const useAccounts = () => useApi<{ items: Account[] }>("/accounts").data?.items ?? [];
export const useCategories = () => useApi<{ items: Category[] }>("/categories").data?.items ?? [];
export const useTags = () => (useApi<{ items: { tag: string }[] }>("/tags").data?.items ?? []).map((t) => t.tag);

export type Settings = {
  timezone: string | null; share_with_viewers: boolean; today: string; viewer: string | null; token_configured: boolean;
};
export const useSettings = () => useApi<Settings>("/settings");
/** Today in the owner's timezone, or null until settings load. */
export const useToday = () => useSettings().data?.today ?? null;

export type DataStatus = {
  accounts: number; transactions: number; trades: number; cash_flows: number; positions: number; balances: number;
  sample_accounts: number; sample_transactions: number; has_sample: boolean;
};

/** Reads and writes the page's query string, so filters survive a reload and can be linked to. */
export function useQuery() {
  const params = useSearchParams();
  const path = usePathname();
  const set = useCallback(
    (changes: Record<string, string | null | undefined>) => {
      const next = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(changes)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      const s = next.toString();
      // Every page reads its data in the browser, so the server has nothing to add here.
      window.history.replaceState(null, "", s ? `${path}?${s}` : path);
    },
    [path],
  );
  return [params, set] as const;
}

/** A preference kept in this browser. */
export function useStored<T extends string>(key: string, initial: T, read?: (storage: Storage) => T): [T, (v: T) => void] {
  const value = useSyncExternalStore(
    (notify) => {
      window.addEventListener("stored", notify);
      return () => window.removeEventListener("stored", notify);
    },
    () => read ? read(localStorage) : (localStorage.getItem(key) as T | null) ?? initial,
    () => initial,
  );
  return [
    value,
    (v) => {
      localStorage.setItem(key, v);
      window.dispatchEvent(new Event("stored"));
    },
  ];
}
