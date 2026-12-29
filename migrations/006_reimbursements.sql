-- Employer reimbursements and savings opportunities sit on top of recurring series.
alter table recurring_items add column if not exists reimbursable boolean not null default false;
alter table recurring_items add column if not exists reimburser text;
alter table recurring_items add column if not exists reimbursable_locked boolean not null default false;
alter table recurring_items add column if not exists unused boolean not null default false;

create table if not exists reimbursements (
  reimbursement_id text primary key,
  recurring_id text not null references recurring_items (recurring_id) on delete cascade,
  transaction_id varchar not null unique references transactions (transaction_id) on delete cascade,
  amount numeric(14, 2) not null,
  status text not null default 'due' check (status in ('due', 'submitted', 'reimbursed', 'written_off')),
  submitted_at date,
  note text,
  report_id text,
  reimbursed_at date,
  deposit_transaction_id varchar references transactions (transaction_id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists reimbursements_status_idx on reimbursements (status, submitted_at);

create table if not exists opportunities (
  opportunity_id text primary key,
  series_id text references recurring_items (recurring_id) on delete set null,
  title text not null,
  detail text,
  est_monthly_savings numeric(14, 2) not null default 0,
  action_url text,
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  source text not null default 'manual' check (source in ('manual', 'detected')),
  created_at timestamptz not null default now()
);
create index if not exists opportunities_status_idx on opportunities (status, created_at desc);
