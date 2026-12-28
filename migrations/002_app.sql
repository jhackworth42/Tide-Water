create table if not exists app_settings (
  key text primary key,
  value jsonb not null
);

-- Everything the app knows about an account beyond the ledger's seven columns.
create table if not exists account_profiles (
  account_id varchar primary key references accounts (account_id) on delete cascade on update cascade,
  kind text not null check (kind in ('cash', 'credit', 'investment', 'crypto', 'loan', 'property')),
  nickname text,
  credit_limit numeric(14, 2),
  apr numeric(6, 3),
  annual_fee numeric(10, 2),
  statement_balance numeric(14, 2),
  minimum_payment numeric(14, 2),
  statement_day int check (statement_day between 1 and 31),
  due_day int check (due_day between 1 and 31),
  include_in_net_worth boolean not null default true,
  notes text,
  updated_at timestamptz not null default now()
);

-- Balances are positive for what an account holds. For credit and loan accounts a
-- positive balance is the amount owed.
create table if not exists balance_history (
  account_id varchar not null,
  balance_date date not null,
  balance numeric(16, 2) not null,
  source text not null default 'manual',
  primary key (account_id, balance_date)
);
create index if not exists balance_history_date_idx on balance_history (balance_date);

create table if not exists categories (
  category_id text primary key,
  name text not null,
  group_name text not null default 'Other',
  kind text not null default 'expense' check (kind in ('expense', 'income', 'transfer')),
  icon text not null default 'circle',
  color text not null default '#8b95a7',
  is_fixed boolean not null default false,
  archived boolean not null default false,
  sort int not null default 100
);

create table if not exists category_rules (
  rule_id text primary key,
  name text,
  priority int not null default 100,
  enabled boolean not null default true,
  match_type text not null default 'contains' check (match_type in ('contains', 'exact', 'regex')),
  pattern text not null default '',
  account_id varchar,
  min_amount numeric(14, 2),
  max_amount numeric(14, 2),
  set_category_id text references categories (category_id) on delete set null,
  add_tags text[] not null default '{}',
  rename_to text,
  set_excluded boolean,
  mark_reviewed boolean not null default false,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists recurring_items (
  recurring_id text primary key,
  name text not null,
  item_type text not null default 'subscription' check (item_type in ('bill', 'subscription', 'income')),
  merchant_match text,
  category_id text references categories (category_id) on delete set null,
  account_id varchar,
  amount numeric(14, 2) not null,
  cadence text not null default 'monthly'
    check (cadence in ('weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'annual')),
  next_due_date date not null,
  status text not null default 'active' check (status in ('active', 'paused', 'canceled')),
  notes text,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);

-- Signed amounts: negative is money out, positive is money in, same as cash_flows.
create table if not exists transactions (
  transaction_id varchar primary key,
  account_id varchar not null,
  txn_date date not null,
  merchant text not null,
  merchant_raw text,
  amount numeric(14, 2) not null,
  currency varchar not null default 'USD',
  status text not null default 'posted' check (status in ('posted', 'pending')),
  category_id text references categories (category_id) on delete set null,
  category_source text not null default 'none' check (category_source in ('none', 'user', 'rule', 'sync', 'auto')),
  tags text[] not null default '{}',
  notes text,
  reviewed boolean not null default false,
  excluded boolean not null default false,
  recurring_id text references recurring_items (recurring_id) on delete set null,
  source text not null default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists transactions_date_idx on transactions (txn_date desc, transaction_id);
create index if not exists transactions_account_idx on transactions (account_id, txn_date desc);
create index if not exists transactions_category_idx on transactions (category_id, txn_date desc);
create index if not exists transactions_review_idx on transactions (txn_date desc) where not reviewed;

create table if not exists transaction_splits (
  split_id text primary key,
  transaction_id varchar not null references transactions (transaction_id) on delete cascade on update cascade,
  category_id text references categories (category_id) on delete set null,
  amount numeric(14, 2) not null,
  notes text,
  position int not null default 0
);
create index if not exists transaction_splits_txn_idx on transaction_splits (transaction_id);

-- A budget applies from its month onward until a later row for the same category
-- replaces it. A null amount means "no budget from this month on".
create table if not exists budgets (
  budget_id text primary key,
  category_id text not null references categories (category_id) on delete cascade,
  month date not null,
  amount numeric(14, 2),
  rollover boolean not null default false,
  is_sample boolean not null default false,
  unique (category_id, month)
);

create table if not exists card_credits (
  credit_id text primary key,
  account_id varchar not null,
  name text not null,
  category text not null default 'other',
  amount_total numeric(12, 2) not null check (amount_total >= 0),
  amount_used numeric(12, 2) not null default 0 check (amount_used >= 0),
  cadence text not null default 'annual'
    check (cadence in ('monthly', 'quarterly', 'semiannual', 'annual', 'one_time')),
  period_start date not null,
  expires_on date not null,
  auto_renew boolean not null default true,
  notes text,
  is_sample boolean not null default false
);

create table if not exists asset_meta (
  asset varchar primary key,
  asset_class text not null,
  is_sample boolean not null default false
);

-- One row per budgetable amount: a split transaction contributes its splits, any
-- other transaction contributes itself.
create or replace view transaction_lines as
select
  t.transaction_id, t.account_id, t.txn_date, t.merchant, t.excluded, t.recurring_id, t.status,
  s.category_id, s.amount,
  coalesce(c.kind, case when s.amount < 0 then 'expense' else 'income' end) as line_kind
from transactions t
join transaction_splits s on s.transaction_id = t.transaction_id
left join categories c on c.category_id = s.category_id
union all
select
  t.transaction_id, t.account_id, t.txn_date, t.merchant, t.excluded, t.recurring_id, t.status,
  t.category_id, t.amount,
  coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end) as line_kind
from transactions t
left join categories c on c.category_id = t.category_id
where not exists (select 1 from transaction_splits s where s.transaction_id = t.transaction_id);

insert into categories (category_id, name, group_name, kind, icon, color, is_fixed, sort) values
  ('rent', 'Rent & Mortgage', 'Home', 'expense', 'home', '#6ea8fe', true, 10),
  ('utilities', 'Utilities', 'Home', 'expense', 'zap', '#f2c14e', true, 11),
  ('internet-phone', 'Internet & Phone', 'Home', 'expense', 'wifi', '#7dc4e4', true, 12),
  ('home-goods', 'Home & Furnishing', 'Home', 'expense', 'sofa', '#c7a27c', false, 13),
  ('groceries', 'Groceries', 'Food', 'expense', 'shopping-basket', '#69c98a', false, 20),
  ('restaurants', 'Restaurants', 'Food', 'expense', 'utensils', '#f28f6b', false, 21),
  ('coffee', 'Coffee', 'Food', 'expense', 'coffee', '#b98563', false, 22),
  ('bars', 'Bars & Nightlife', 'Food', 'expense', 'wine', '#d87fa6', false, 23),
  ('gas', 'Gas & Charging', 'Transport', 'expense', 'fuel', '#e4a853', false, 30),
  ('rideshare', 'Rideshare & Transit', 'Transport', 'expense', 'car', '#8fa7f5', false, 31),
  ('auto', 'Car Payment & Insurance', 'Transport', 'expense', 'shield', '#7f93b2', true, 32),
  ('shopping', 'Shopping', 'Lifestyle', 'expense', 'shopping-bag', '#c18bf0', false, 40),
  ('clothing', 'Clothing', 'Lifestyle', 'expense', 'shirt', '#e28fd0', false, 41),
  ('entertainment', 'Entertainment', 'Lifestyle', 'expense', 'ticket', '#f07c7c', false, 42),
  ('subscriptions', 'Subscriptions', 'Lifestyle', 'expense', 'repeat', '#5fc9c0', true, 43),
  ('fitness', 'Health & Fitness', 'Lifestyle', 'expense', 'dumbbell', '#85cf5f', false, 44),
  ('personal-care', 'Personal Care', 'Lifestyle', 'expense', 'sparkles', '#f4a7b9', false, 45),
  ('travel', 'Travel', 'Lifestyle', 'expense', 'plane', '#4fb3e8', false, 46),
  ('medical', 'Medical', 'Wellbeing', 'expense', 'heart-pulse', '#ef6f8b', false, 50),
  ('education', 'Education', 'Wellbeing', 'expense', 'book-open', '#9aa5f0', false, 51),
  ('gifts', 'Gifts & Donations', 'Giving', 'expense', 'gift', '#f3b05f', false, 60),
  ('fees', 'Fees & Interest', 'Financial', 'expense', 'receipt', '#a3a9b8', false, 70),
  ('loan-payment', 'Loan Payments', 'Financial', 'expense', 'landmark', '#8796b5', true, 71),
  ('taxes', 'Taxes', 'Financial', 'expense', 'file-text', '#99907f', false, 72),
  ('other', 'Other', 'Other', 'expense', 'circle', '#8b95a7', false, 90),
  ('paycheck', 'Paycheck', 'Income', 'income', 'banknote', '#4cc38a', false, 100),
  ('interest-dividends', 'Interest & Dividends', 'Income', 'income', 'percent', '#6bd0a5', false, 101),
  ('other-income', 'Other Income', 'Income', 'income', 'plus', '#8bdab8', false, 102),
  ('transfer', 'Transfer', 'Transfers', 'transfer', 'arrow-left-right', '#76819a', false, 110),
  ('card-payment', 'Credit Card Payment', 'Transfers', 'transfer', 'credit-card', '#76819a', false, 111),
  ('investing', 'Investment Contribution', 'Transfers', 'transfer', 'trending-up', '#76819a', false, 112)
on conflict (category_id) do nothing;
