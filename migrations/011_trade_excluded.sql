-- Soft-delete for cross-source Hyperliquid duplicates. Rows stay for audit.
alter table trades add column if not exists excluded boolean;
alter table trades add column if not exists excluded_reason text;
alter table trades add column if not exists excluded_match varchar;
