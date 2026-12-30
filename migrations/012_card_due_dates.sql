-- Issuer due dates from a liabilities feed. due_day stays the fallback estimate.
alter table account_profiles add column if not exists next_payment_due_date date;
