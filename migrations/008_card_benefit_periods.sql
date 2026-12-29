-- Accept the catalog periods the owner actually uses, and remember the original label.
alter table card_benefits drop constraint if exists card_benefits_period_check;
alter table card_benefits add constraint card_benefits_period_check
  check (period in ('monthly', 'quarterly', 'semiannual', 'annual', 'account_year', 'every_4_years', 'one_time', 'per_purchase'));
alter table card_benefits add column if not exists original_period text;
