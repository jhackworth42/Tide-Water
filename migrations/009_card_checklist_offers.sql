-- Checklist kind, how-to text, per-period ticks, and card offers.
alter table card_benefits add column if not exists kind text not null default 'credit';
alter table card_benefits add column if not exists how_to_use text;
alter table card_benefits drop constraint if exists card_benefits_kind_check;
alter table card_benefits add constraint card_benefits_kind_check
  check (kind in ('credit', 'perk', 'protection', 'status', 'earn_rate', 'lounge', 'insurance'));

create table if not exists card_benefit_ticks (
  benefit_id text not null references card_benefits (benefit_id) on delete cascade,
  period_start date not null,
  manual_status text not null check (manual_status in ('used', 'active', 'unused', 'unknown', 'na')),
  primary key (benefit_id, period_start)
);

create table if not exists card_offers (
  id text not null,
  issuer text not null,
  account_id varchar,
  merchant text not null,
  headline text not null,
  spend_threshold numeric(12, 2) not null default 0,
  reward_amount numeric(12, 2) not null default 0,
  reward_type text not null default 'statement_credit',
  expires_at date,
  enrolled boolean not null default false,
  status text not null default 'available' check (status in ('available', 'added', 'redeemed', 'expired')),
  source text,
  seen_at timestamptz not null default now(),
  primary key (issuer, id)
);
create index if not exists card_offers_status_idx on card_offers (status, expires_at);
