"use client";

import { useState } from "react";
import { cn } from "@/components/ui";
import { qs, useApi } from "@/lib/api";
import { money, signed } from "@/lib/format";
import type { getTaxHarvest } from "@/server/tlh";

type Harvest = Awaited<ReturnType<typeof getTaxHarvest>>;

export function TaxHarvestCard() {
  const [asOf, setAsOf] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const { data } = useApi<Harvest>(`/tax/harvest${qs({ as_of: asOf || undefined })}`);
  if (!data) return null;
  const grouped = new Map<string, typeof data.candidates>();
  for (const row of data.candidates) {
    const key = `${row.account_id}|${row.asset}`;
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  const top = [...grouped.values()].map((rows) => ({
    id: `${rows[0].account_id}|${rows[0].asset}`,
    asset: rows[0].asset,
    gain: rows.reduce((sum, row) => sum + (row.gain ?? 0), 0),
    rows,
  })).sort((a, b) => a.gain - b.gain).slice(0, 5);
  const max = Math.max(1, ...top.map((row) => Math.abs(row.gain ?? 0)));
  const aggregate = data.candidates.some((row) => row.basis_source === "aggregate");
  return (
    <section className="mt-4 rounded-2xl border bg-surface p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Tax-loss harvest</h2>
          <p className="mt-1 text-2xl font-semibold tracking-tight">{money(data.harvestable_short_term + data.harvestable_long_term)}</p>
          <p className="text-sm text-muted">This year {money(data.estimated_tax_saved_this_year)} · carryforward {money(data.carryforward_added)}</p>
          <p className="text-sm text-muted">estimate, not tax advice</p>
          {data.offset_already_used && <p className="text-sm text-muted">Already past the $3k offset — extra losses carry forward</p>}
        </div>
        <label className="text-[13px] text-muted">
          As of
          <input type="date" value={asOf || data.as_of} onChange={(e) => setAsOf(e.target.value)} className="ml-2 h-8 rounded-lg border bg-bg px-2 text-sm text-text" />
        </label>
      </div>
      {aggregate && <p className="mt-2 text-[13px] text-muted">Aggregate basis</p>}
      <ul className="mt-3">
        {top.length === 0 && <li className="text-sm text-muted">No candidates</li>}
        {top.map((row) => (
          <li key={row.id}>
            <button type="button" className="grid w-full grid-cols-[4.5rem_minmax(0,1fr)_5.5rem] items-center gap-2 py-1.5 text-left text-sm" onClick={() => setOpen(open === row.id ? null : row.id)}>
              <span className="truncate font-medium">{row.asset}</span>
              <span className="relative h-2 rounded-full bg-raised">
                <span className="absolute top-0 h-2 rounded-full bg-bad" style={{ width: `${Math.abs(row.gain ?? 0) / max * 100}%` }} />
              </span>
              <span className="text-right text-bad">{signed(row.gain ?? 0)}</span>
            </button>
            {open === row.id && row.rows.map((lot) => (
              <p key={lot.id} className="pb-2 text-[13px] text-muted">
                {lot.label ?? lot.acquired ?? "Lot"} · {lot.term === "unknown" ? "Term unknown" : lot.term === "long" ? "Long-term" : `Short-term · ${lot.days_to_long_term} days to long-term`}
                {lot.wash_sale ? ` · Wash sale through ${lot.wash_sale_until}` : ""}
                {lot.basis_source === "aggregate" ? " · Estimated" : ""}
                {lot.replacement ? ` · ${lot.replacement.note}` : ""}
                {" · "}{signed(lot.gain ?? 0)}
              </p>
            ))}
          </li>
        ))}
      </ul>
      <p className={cn("mt-2 text-[13px] text-muted")}>{data.crypto_note}</p>
      <p className="mt-1 text-[13px] text-muted">{data.specific_shares_note}</p>
    </section>
  );
}
