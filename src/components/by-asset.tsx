"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Donut, PALETTE } from "@/components/charts";
import { Button, cn, Input, Loading } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { isCoinbaseAccount, isVanguardAccount } from "@/lib/asset-buckets";
import { money, percent, quantity } from "@/lib/format";
import type { getByAsset } from "@/server/by-asset";
import type { AccountCoverage } from "@/server/investments";

export function ByAssetView() {
  const { data, error, mutate } = useApi<Awaited<ReturnType<typeof getByAsset>>>("/investments/by-asset");
  const [openClass, setOpenClass] = useState<string | null>(null);
  const [openAsset, setOpenAsset] = useState<string | null>(null);
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const slices = data.classes.filter((c) => c.value > 0).map((c, i) => ({ key: c.key, label: c.label, value: c.value, color: PALETTE[i % PALETTE.length] }));
  return (
    <div className="space-y-3">
      <div className="flex justify-center">
        <Donut slices={slices} size={148} describe="By asset">{<span className="text-sm font-semibold">{money(data.bucket_total)}</span>}</Donut>
      </div>
      <ul className="overflow-hidden rounded-2xl border bg-surface">
        {data.classes.map((bucket) => {
          const open = openClass === bucket.key;
          return (
            <li key={bucket.key} className="border-b last:border-0">
              <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left" aria-expanded={open} onClick={() => setOpenClass(open ? null : bucket.key)}>
                <span className="min-w-0 flex-1 text-sm font-medium">{bucket.label}</span>
                <span className="text-right text-sm">
                  <span className="block font-medium">{money(bucket.value)}</span>
                  <span className="block text-[13px] text-muted">{percent(bucket.share_of_net_worth, 0)} of net worth</span>
                </span>
                <ChevronDown className={cn("size-4 text-muted", open && "rotate-180")} />
              </button>
              {open && (
                <ul className="border-t">
                  {bucket.assets.map((asset) => {
                    const assetOpen = openAsset === asset.key;
                    return (
                      <li key={asset.key} className="border-b last:border-0">
                        <button type="button" className="flex w-full items-baseline justify-between gap-3 px-4 py-2 text-left text-sm" aria-expanded={assetOpen} onClick={() => setOpenAsset(assetOpen ? null : asset.key)}>
                          <span className="min-w-0 truncate font-medium">{asset.symbol}</span>
                          <span>{money(asset.value)}</span>
                        </button>
                        {assetOpen && (
                          <ul className="px-4 pb-2 text-[13px] text-muted">
                            {asset.quantity != null && <li className="py-0.5">{quantity(asset.quantity)}</li>}
                            {asset.accounts.map((row) => (
                              <li key={row.account_id} className="flex justify-between gap-3 py-0.5">
                                <span className="min-w-0 truncate">{row.account_name}</span>
                                <span>{money(row.value)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function EmptyHoldings({ account, coverage }: { account: { account_id: string; name: string; institution: string | null; account_name?: string | null; kind: string }; coverage?: AccountCoverage | null }) {
  const coinbase = isCoinbaseAccount(account);
  const manual = !coinbase && (account.kind === "investment" || isVanguardAccount(account));
  return (
    <div className="px-4 pb-3">
      <p className="text-sm text-muted">
        {coinbase ? "Connect Coinbase (read-only key) to see coins" : coverage?.gap_note ?? "No holdings stored"}
      </p>
      {manual && <ManualHoldingForm accountId={account.account_id} />}
    </div>
  );
}

function ManualHoldingForm({ accountId }: { accountId: string }) {
  const [asset, setAsset] = useState("");
  const [shares, setShares] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="mt-2 flex gap-2" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      const saved = await send("POST", `/accounts/${encodeURIComponent(accountId)}/holdings`, { asset, quantity: Number(shares) }, "Holding saved");
      setBusy(false);
      if (saved) { setAsset(""); setShares(""); }
    }}>
      <Input aria-label="Symbol" placeholder="Symbol" value={asset} onChange={(e) => setAsset(e.target.value)} />
      <Input aria-label="Shares" placeholder="Shares" inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} />
      <Button type="submit" size="sm" busy={busy}>Add</Button>
    </form>
  );
}
