"use client";

import { Settings } from "lucide-react";
import { useState } from "react";
import { IconButton, Modal } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { formatShort } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import type { CardFunding } from "@/lib/bank-alerts";
import type { getBankAlerts } from "@/server/bank-alerts";
import type { Account } from "@/server/accounts";

type Alerts = Awaited<ReturnType<typeof getBankAlerts>>;

function lineFor(forecast: Alerts, accounts: Account[]) {
  const cards = forecast.payments.filter((p) => p.source === "card").sort((a, b) => a.date.localeCompare(b.date));
  const next = cards[0];
  if (!next) return "No card payment due soon";
  const amount = next.amount == null ? "amount unknown" : money(next.amount);
  const due = `${next.date_estimated ? "estimated due" : "due"} ${formatShort(next.date)}`;
  const bank = accounts.find((a) => a.account_id === next.account_id);
  const cover = !next.account_id ? "no paying account"
    : next.amount == null ? bank?.name ?? "paying account"
    : bank && bank.balance >= next.amount ? `${bank.name} covers it`
    : `${bank?.name ?? "The paying account"} is short`;
  return `${next.name} ${amount} ${due} · ${cover}`;
}

export function UpcomingPayments() {
  const { data: forecast, mutate } = useApi<Alerts>("/bank-alerts");
  const { data: accounts } = useApi<{ items: Account[] }>("/accounts");
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const items = accounts?.items ?? [];
  const cards = items.filter((a) => a.kind === "credit" && a.active);
  const banks = items.filter((a) => a.kind === "cash" && a.active);
  const patch = async (body: { buffer?: number; lead_business_days?: number; card?: CardFunding }) => {
    setSaving(true);
    try {
      await send("PATCH", "/bank-alerts/settings", body);
      await mutate();
    } finally {
      setSaving(false);
    }
  };
  const config = (card: Account): CardFunding => forecast?.settings.cards.find((c) => c.card_id === card.account_id) ?? {
    card_id: card.account_id, funding_account_id: null, basis: "statement", handled_date: null,
  };

  return (
    <section className="rounded-2xl border bg-surface px-4 py-3">
      <div className="flex items-center gap-2">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="block text-[13px] text-muted">Upcoming card payments</span>
          <span className="mt-0.5 block text-sm leading-snug">{forecast ? lineFor(forecast, items) : "Checking payments…"}</span>
        </button>
        <IconButton label="Payment settings" onClick={() => setSettings(true)}><Settings className="size-4" /></IconButton>
      </div>
      {open && forecast && (
        <ul className="mt-3 border-t pt-2 text-sm">
          {forecast.payments.filter((p) => p.source === "card").map((p) => (
            <li key={p.id} className="flex justify-between gap-3 py-1.5">
              <span className="min-w-0 truncate">{p.name}<span className="text-muted"> · {p.date_estimated ? "estimated " : ""}{formatShort(p.date)}</span></span>
              <span className="shrink-0 font-medium">{p.amount == null ? "–" : money(p.amount)}</span>
            </li>
          ))}
          {forecast.alerts.filter((a) => a.kind === "shortfall" || a.kind === "buffer").map((a) => (
            <li key={a.id} className="py-1.5 text-warn">{a.name}: {a.kind === "shortfall" ? "short" : "below buffer"}{a.amount != null && ` by ${money(a.amount)}`}</li>
          ))}
        </ul>
      )}
      <Modal open={settings} onClose={() => setSettings(false)} title="Payment settings">
        {forecast && (
          <div className="space-y-3 text-sm">
            <label className="flex items-center justify-between gap-3">Checking buffer
              <select disabled={saving} className="h-9 rounded-lg border bg-bg px-2" value={forecast.settings.buffer} onChange={(e) => void patch({ buffer: Number(e.target.value) })}>
                {[...new Set([0, 250, 500, 1000, 2000, forecast.settings.buffer])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{money0(n)}</option>)}
              </select>
            </label>
            <label className="flex items-center justify-between gap-3">Lead time
              <select disabled={saving} className="h-9 rounded-lg border bg-bg px-2" value={forecast.settings.lead_business_days} onChange={(e) => void patch({ lead_business_days: Number(e.target.value) })}>
                {[3, 5, 7, 10, 14].map((n) => <option key={n} value={n}>{n} days</option>)}
              </select>
            </label>
            {cards.map((card) => {
              const c = config(card);
              return (
                <div key={card.account_id} className="border-t pt-3">
                  <p className="font-medium">{card.name}</p>
                  <label className="mt-2 flex items-center justify-between gap-3">Pays from
                    <select disabled={saving || c.basis === "recurring"} className="h-9 max-w-44 rounded-lg border bg-bg px-2" value={c.funding_account_id ?? ""} onChange={(e) => void patch({ card: { ...c, funding_account_id: e.target.value || null } })}>
                      <option value="">Unassigned</option>
                      {banks.map((b) => <option key={b.account_id} value={b.account_id}>{b.name}</option>)}
                    </select>
                  </label>
                  <label className="mt-2 flex items-center justify-between gap-3">Amount
                    <select disabled={saving} className="h-9 rounded-lg border bg-bg px-2" value={c.basis} onChange={(e) => void patch({ card: { ...c, basis: e.target.value as CardFunding["basis"] } })}>
                      <option value="statement">Statement</option>
                      <option value="minimum">Minimum</option>
                      <option value="recurring">Recurring</option>
                    </select>
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </Modal>
    </section>
  );
}
