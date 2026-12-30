-- Money saved or earned by acting on a suggestion. Estimates stay separate from confirmed amounts.
create table if not exists grok_savings (
  entry_id text primary key,
  entry_date date not null,
  action text not null,
  annual_value_usd double precision not null default 0,
  one_time_value_usd double precision not null default 0,
  basis text not null,
  status text not null check (status in ('estimate', 'confirmed')),
  type text not null check (type in ('subscription', 'yield', 'refund', 'tax', 'spending')),
  category text,
  replaced_by_tidewater boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into grok_savings (entry_id, entry_date, action, annual_value_usd, one_time_value_usd, basis, status, type, category, replaced_by_tidewater)
values
  (
    'grok_roth_cash_20261230',
    '2026-12-30',
    'Invested idle Roth IRA cash (~$2,619.32 at Robinhood) instead of leaving it uninvested',
    105,
    0,
    'Assumes ~4% yield on $2,619 vs 0%; confirm from Robinhood next month',
    'estimate',
    'yield',
    'cash yield',
    false
  ),
  (
    'grok_copilot_20261230',
    '2026-12-30',
    'Cancel Copilot Money (replaced by Tidewater)',
    95,
    0,
    'Copilot Money subscription at $95 a year, cancelled because Tidewater replaces it',
    'estimate',
    'subscription',
    'subscription',
    true
  ),
  (
    'grok_cointracker_20261230',
    '2026-12-30',
    'Cancel CoinTracker (replaced by Tidewater)',
    200,
    0,
    'CoinTracker subscription at about $200 a year, cancelled because Tidewater replaces it',
    'estimate',
    'subscription',
    'subscription',
    true
  )
on conflict (entry_id) do nothing;
