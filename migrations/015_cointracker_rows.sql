-- Full CoinTracker rows, so a later partial export adds to the earlier file instead of replacing it.
alter table cointracker_imports add column if not exists row jsonb;
alter table cointracker_imports add column if not exists wallet_prefix text;

-- An official broker snapshot. Later CoinTracker imports must not replace it.
create table if not exists holdings_overrides (
  account_id text primary key,
  as_of date not null,
  source text not null,
  positions jsonb not null,
  saved_at timestamptz not null default now()
);
