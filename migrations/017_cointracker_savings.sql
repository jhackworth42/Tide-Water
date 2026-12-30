-- Correct the CoinTracker seed if 016 already stored the earlier $200 estimate.
insert into grok_savings (entry_id, entry_date, action, annual_value_usd, one_time_value_usd, basis, status, type, category, replaced_by_tidewater)
values (
  'grok_cointracker_20261230',
  '2026-12-30',
  'Cancel CoinTracker (replaced by Tidewater)',
  280,
  0,
  'Charged 2x $140 on Amex Plat 3005 on Dec 30, 2025; Prime auto-renews Dec 30, 2026',
  'estimate',
  'subscription',
  'subscription',
  true
)
on conflict (entry_id) do update set
  annual_value_usd = excluded.annual_value_usd,
  basis = excluded.basis,
  action = excluded.action,
  type = excluded.type,
  category = excluded.category,
  replaced_by_tidewater = excluded.replaced_by_tidewater,
  updated_at = now();
