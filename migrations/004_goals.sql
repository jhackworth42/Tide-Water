-- Savings goals. A goal can follow one account's balance, or a saved amount entered by hand.
create table if not exists goals (
  goal_id text primary key,
  name text not null,
  target_amount numeric(14, 2) not null check (target_amount > 0),
  saved_amount numeric(14, 2) not null default 0,
  target_date date,
  account_id varchar references accounts (account_id) on delete set null,
  status text not null default 'active' check (status in ('active', 'ready', 'archived')),
  notes text,
  created_at timestamptz not null default now()
);
