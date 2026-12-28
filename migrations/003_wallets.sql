-- Crypto wallets the app reads from public blockchain servers. A wallet's id is also
-- the account_id of the account its balances are written to.
create table if not exists wallets (
  id text primary key,
  label text,
  address text not null,
  kind text not null check (kind in ('evm', 'solana', 'hyperliquid')),
  chains text[] not null default '{}',
  enabled boolean not null default true,
  last_synced_at timestamptz,
  last_sync_status text check (last_sync_status in ('ok', 'partial', 'error')),
  last_sync_error text,
  -- What each chain or venue held when it last answered, so one that is down keeps its last known balance.
  holdings jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (kind, address)
);
