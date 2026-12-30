-- The only account a wallet may retire is the manual balance-only row recorded here.
-- Matching on a shared address is not allowed.
create table if not exists wallet_shadows (
  wallet_id text primary key,
  account_id text not null unique
);

-- CoinTracker rows already applied. A newer export can add ids without replaying old ones.
create table if not exists cointracker_imports (
  transaction_id text primary key,
  imported_at timestamptz not null default now()
);
