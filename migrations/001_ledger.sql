-- The trade-ledger tables. Column names, order, types and primary keys mirror the
-- DuckDB ledger's db.py so rows move between the two without any mapping.
-- App-only fields live in 002_app.sql, never here.
create table if not exists accounts (
  account_id varchar primary key,
  institution varchar,
  account_name varchar,
  account_type varchar,
  last4 varchar,
  source varchar,
  active boolean
);

create table if not exists trades (
  trade_key varchar primary key,
  source varchar,
  account_id varchar,
  institution varchar,
  account_name varchar,
  trade_date date,
  trade_ts_utc timestamp,
  asset varchar,
  asset_name varchar,
  asset_class varchar,
  side varchar,
  quantity double precision,
  price double precision,
  notional_usd double precision,
  fee double precision,
  fee_asset varchar,
  order_id varchar,
  tx_hash varchar,
  raw_type varchar,
  is_cash_sweep boolean,
  ingested_at timestamp
);
create index if not exists trades_date_idx on trades (trade_date desc);
create index if not exists trades_account_idx on trades (account_id, trade_date desc);
create index if not exists trades_asset_idx on trades (asset);

create table if not exists cash_flows (
  flow_key varchar primary key,
  source varchar,
  account_id varchar,
  institution varchar,
  account_name varchar,
  flow_date date,
  flow_ts_utc timestamp,
  flow_type varchar,
  asset varchar,
  amount double precision,
  currency varchar,
  notes varchar,
  ingested_at timestamp
);
create index if not exists cash_flows_date_idx on cash_flows (flow_date desc);

create table if not exists positions_snapshots (
  snapshot_key varchar primary key,
  snapshot_date date,
  source varchar,
  account_id varchar,
  institution varchar,
  account_name varchar,
  asset varchar,
  asset_name varchar,
  quantity double precision,
  price double precision,
  value_usd double precision,
  cost_basis_usd double precision,
  ingested_at timestamp
);
create index if not exists positions_account_idx on positions_snapshots (account_id, snapshot_date desc);

create table if not exists ingest_runs (
  run_id varchar,
  started_at timestamp,
  source varchar,
  rows_read bigint,
  rows_inserted bigint,
  status varchar,
  notes varchar
);
create index if not exists ingest_runs_started_idx on ingest_runs (started_at desc);
