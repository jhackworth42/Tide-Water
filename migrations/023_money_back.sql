create table if not exists return_windows (
  merchant text primary key,
  days int not null check (days > 0)
);
insert into return_windows (merchant, days) values
  ('amazon', 30), ('target', 90), ('costco', 90), ('apple', 14), ('lululemon', 30)
on conflict (merchant) do nothing;

create table if not exists expected_refunds (
  refund_id text primary key,
  merchant text not null,
  amount numeric(14, 2) not null,
  marked_on date not null,
  note text,
  transaction_id varchar,
  created_at timestamptz not null default now()
);

create table if not exists money_findings (
  finding_id text primary key,
  kind text not null check (kind in ('duplicate', 'refund', 'return_window')),
  status text not null default 'open' check (status in ('open', 'dismissed', 'claimed', 'recovered')),
  merchant text,
  amount numeric(14, 2),
  recovered numeric(14, 2) not null default 0,
  detail text,
  transaction_ids jsonb not null default '[]'::jsonb,
  due_on date,
  savings_entry_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists trials (
  trial_id text primary key,
  service text not null,
  started_on date,
  ends_on date not null,
  price_after numeric(14, 2),
  card text,
  status text not null default 'active' check (status in ('active', 'canceled', 'converted')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists price_watches (
  watch_id text primary key,
  kind text not null check (kind in ('purchase', 'flight')),
  item text,
  merchant text,
  airline text,
  confirmation text,
  route text,
  depart_on date,
  return_on date,
  fare_brand text,
  price_paid numeric(14, 2) not null,
  url text,
  return_by date,
  refundable boolean,
  changeable boolean,
  basic_economy boolean not null default false,
  latest_price numeric(14, 2),
  checked_on date,
  history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists settlements (
  settlement_id text primary key,
  name text not null,
  url text,
  deadline date,
  eligibility text,
  proof_needed text,
  estimated_payout numeric(14, 2),
  status text not null default 'candidate' check (status in ('candidate', 'filed', 'paid', 'dismissed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
