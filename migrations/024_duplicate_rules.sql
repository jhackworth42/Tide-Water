create table if not exists duplicate_merchant_rules (
  merchant text primary key,
  never_duplicate boolean not null default true,
  updated_at timestamptz not null default now()
);
