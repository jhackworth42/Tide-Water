-- Card benefit catalog pushed by the owner. Usage is computed from transactions.
create table if not exists card_benefit_catalog (
  account_id varchar primary key,
  name text,
  mask text,
  product text,
  annual_fee numeric(12, 2) not null default 0,
  earn_rates jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists card_benefits (
  benefit_id text primary key,
  account_id varchar not null references card_benefit_catalog (account_id) on delete cascade,
  name text not null,
  amount numeric(12, 2) not null default 0,
  period text not null check (period in ('monthly', 'quarterly', 'semiannual', 'annual', 'account_year')),
  period_amount numeric(12, 2) not null default 0,
  eligible_merchants jsonb not null default '[]'::jsonb,
  enrollment_required boolean not null default false,
  credit_descriptor_patterns jsonb not null default '[]'::jsonb,
  merchant_patterns jsonb not null default '[]'::jsonb,
  reset text,
  notes text,
  source_url text,
  uncertain boolean not null default false,
  in_app_only boolean not null default false
);
create index if not exists card_benefits_account_idx on card_benefits (account_id);

create table if not exists card_benefit_state (
  benefit_id text primary key references card_benefits (benefit_id) on delete cascade,
  manual_used numeric(12, 2),
  snoozed_until date,
  dont_care boolean not null default false,
  note text
);
