-- Always-on perks, detection mode, and any extra catalog fields.
alter table card_benefits drop constraint if exists card_benefits_period_check;
alter table card_benefits add constraint card_benefits_period_check
  check (period in ('monthly', 'quarterly', 'semiannual', 'annual', 'account_year', 'every_4_years', 'one_time', 'per_purchase', 'always'));
alter table card_benefits drop constraint if exists card_benefits_kind_check;
alter table card_benefits add column if not exists detectable text;
alter table card_benefits add column if not exists extras jsonb not null default '{}'::jsonb;
