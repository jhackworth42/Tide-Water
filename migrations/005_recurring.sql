-- Detected series remember the merchant key they came from, and whether Jack ignored them.
alter table recurring_items add column if not exists series_key text;
alter table recurring_items add column if not exists ignored boolean not null default false;
alter table recurring_items add column if not exists detected boolean not null default false;
alter table recurring_items add column if not exists times_seen integer;
alter table recurring_items add column if not exists first_seen date;
create unique index if not exists recurring_series_key_idx on recurring_items (series_key) where series_key is not null;
