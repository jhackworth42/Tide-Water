-- Merchant patterns that mark a bank transfer as capital sent to a platform.
create table if not exists capital_destinations (
  destination_id text primary key,
  label text not null,
  patterns text[] not null,
  sort int not null default 100
);

create table if not exists capital_overrides (
  transaction_id varchar primary key references transactions (transaction_id) on delete cascade on update cascade,
  destination_id text references capital_destinations (destination_id) on delete set null,
  treat_as text not null check (treat_as in ('capital', 'spending')),
  updated_at timestamptz not null default now()
);

insert into capital_destinations (destination_id, label, patterns, sort) values
  ('fidelity', 'Fidelity', array['fidelity'], 10),
  ('robinhood', 'Robinhood', array['robinhood'], 20),
  ('coinbase', 'Coinbase', array['coinbase'], 30),
  ('kraken', 'Kraken', array['kraken'], 40),
  ('hyperliquid', 'Hyperliquid', array['hyperliquid', 'hyper liquid'], 50),
  ('empower', 'Empower', array['empower'], 60),
  ('vanguard', 'Vanguard', array['vanguard'], 70),
  ('betterment', 'Betterment', array['betterment'], 80),
  ('etrade', 'E*TRADE', array['e*trade', 'etrade', 'e-trade', 'e trade'], 90)
on conflict (destination_id) do nothing;

create or replace function capital_destination(merchant text, raw text, txn_id text)
returns text
language sql
stable
as $$
  select case
    when o.treat_as = 'spending' then null
    when o.treat_as = 'capital' then o.destination_id
    when lower(coalesce(merchant, '') || ' ' || coalesce(raw, '')) like '%venmo%' then null
    else (
      select d.destination_id
      from capital_destinations d
      where exists (
        select 1 from unnest(d.patterns) p
        where position(lower(p) in lower(coalesce(merchant, ''))) > 0
           or position(lower(p) in lower(coalesce(raw, ''))) > 0
      )
      order by d.sort
      limit 1
    )
  end
  from (select 1) _
  left join capital_overrides o on o.transaction_id = txn_id
$$;

create or replace view transaction_lines as
select
  t.transaction_id, t.account_id, t.txn_date, t.merchant, t.excluded, t.recurring_id, t.status,
  s.category_id, s.amount,
  case
    when capital_destination(t.merchant, t.merchant_raw, t.transaction_id) is not null then 'transfer'
    else coalesce(c.kind, case when s.amount < 0 then 'expense' else 'income' end)
  end as line_kind
from transactions t
join transaction_splits s on s.transaction_id = t.transaction_id
left join categories c on c.category_id = s.category_id
union all
select
  t.transaction_id, t.account_id, t.txn_date, t.merchant, t.excluded, t.recurring_id, t.status,
  t.category_id, t.amount,
  case
    when capital_destination(t.merchant, t.merchant_raw, t.transaction_id) is not null then 'transfer'
    else coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end)
  end as line_kind
from transactions t
left join categories c on c.category_id = t.category_id
where not exists (select 1 from transaction_splits s where s.transaction_id = t.transaction_id);
