-- Broker lot exports. These replace the estimated residual lot when they cover the shares.
create table if not exists imported_lots (
  lot_key text primary key,
  account_id text not null,
  asset text not null,
  acquired date,
  quantity double precision not null,
  cost double precision,
  source text not null,
  imported_at timestamptz not null default now()
);
create index if not exists imported_lots_account_idx on imported_lots (account_id, asset);
