create table if not exists investing_manual (
  entry_id text primary key,
  account text not null check (account in ('roth_ira', '401k', 'other')),
  year int not null,
  month int check (month between 1 and 12),
  amount numeric(14, 2) not null,
  automatic boolean not null default false,
  note text,
  spread_from int check (spread_from between 1 and 12),
  spread_to int check (spread_to between 1 and 12),
  is_seed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into investing_manual (entry_id, account, year, month, amount, automatic, note, spread_from, spread_to, is_seed)
values
  ('seed-roth-2026', 'roth_ira', 2026, null, 7500, false, '2026 Roth IRA contribution. Month unknown. May overlap Robinhood transfers.', null, null, true),
  ('seed-401k-2026', '401k', 2026, null, 23500, true, '2026 401(k) payroll contributions, spread evenly July through December.', 7, 12, true)
on conflict (entry_id) do nothing;
