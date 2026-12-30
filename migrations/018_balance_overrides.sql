-- A user-reported balance wins over a stale link until a newer Plaid sync arrives.
create table if not exists balance_overrides (
  account_id varchar primary key references accounts (account_id) on delete cascade on update cascade,
  balance numeric(16, 2) not null,
  as_of date not null,
  note text,
  created_at timestamptz not null default now()
);

insert into balance_overrides (account_id, balance, as_of, note)
select a.account_id, 1700, '2026-12-30', 'User-reported; Marcus link broken since Oct 24'
from accounts a
where a.account_id = '05afd3be-6c39-422f-aaa5-aeef446e25be'
   or (
     a.last4 = '6302'
     and (
       a.institution ilike '%marcus%'
       or a.account_name ilike '%marcus%'
       or a.account_name ilike '%online savings%'
     )
     and not exists (
       select 1 from accounts exact where exact.account_id = '05afd3be-6c39-422f-aaa5-aeef446e25be'
     )
   )
on conflict (account_id) do nothing;
