update capital_destinations
set label = 'E*TRADE / Morgan Stanley',
    patterns = array['e*trade', 'etrade', 'e-trade', 'e trade', 'morgan stanley']
where destination_id = 'etrade';

create or replace function flow_class(merchant text, raw text)
returns text
language sql
immutable
as $$
  select case
    when hay like '%fedwire%' and (hay like '%variant opportunity fund%' or hay like '%variant fund ii%' or hay like '%variant fund iii%') then 'variant'
    when hay like '%remote online deposit%' then 'deposit'
    when hay like '%acctverify%' then 'internal'
    when hay like '%irs%'
      or hay like '%internal revenue%'
      or hay like '%dept of revenue%'
      or hay like '%department of revenue%'
      or hay like '%franchise tax%'
      or hay like '%state tax%'
      or hay like '%tax payment%' then 'tax'
    when hay like '%autopay payment%'
      or hay like '%automatic payment - thank%'
      or hay like '%payment thank you%'
      or hay like '%chase credit crd%'
      or hay like '%american express ach pmt%'
      or hay like '%returned payment%'
      or hay like '%credit card payment%'
      or hay like '%cardmember%' then 'card_payment'
    when hay like '%internet transfer%'
      or hay like '%marcus%'
      or hay like '%goldman sachs%'
      or hay like '%capital one transfer%'
      or hay like '%capital one bank%'
      or hay like '%capital one 360%'
      or hay like '%capital one%0620%'
      or hay like '%barclays%'
      or hay like '%sofi%'
      or (hay like '%chase%' and hay like '%9012%') then 'internal'
    else null
  end
  from (select lower(coalesce(merchant, '') || ' ' || coalesce(raw, '')) as hay) s
$$;

create or replace view transaction_lines as
select
  t.transaction_id, t.account_id, t.txn_date, t.merchant, t.excluded, t.recurring_id, t.status,
  s.category_id, s.amount,
  case
    when capital_destination(t.merchant, t.merchant_raw, t.transaction_id) is not null then 'transfer'
    when t.category_id = 'card-payment' or flow_class(t.merchant, t.merchant_raw) = 'card_payment' then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) = 'internal' and (
      lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%internet transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%acctverify%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one bank%'
      or coalesce(c.kind, '') = 'transfer'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%deposit%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%withdrawal%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%xfer%'
    ) then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) in ('variant', 'deposit') then 'income'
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
    when t.category_id = 'card-payment' or flow_class(t.merchant, t.merchant_raw) = 'card_payment' then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) = 'internal' and (
      lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%internet transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%acctverify%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%capital one bank%'
      or coalesce(c.kind, '') = 'transfer'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%transfer%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%deposit%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%withdrawal%'
      or lower(coalesce(t.merchant, '') || ' ' || coalesce(t.merchant_raw, '')) like '%xfer%'
    ) then 'transfer'
    when flow_class(t.merchant, t.merchant_raw) in ('variant', 'deposit') then 'income'
    else coalesce(c.kind, case when t.amount < 0 then 'expense' else 'income' end)
  end as line_kind
from transactions t
left join categories c on c.category_id = t.category_id
where not exists (select 1 from transaction_splits s where s.transaction_id = t.transaction_id);
