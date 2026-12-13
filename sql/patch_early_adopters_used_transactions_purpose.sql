-- Run in Supabase SQL Editor if early_adopters_module.sql was applied BEFORE
-- ea_beta_balance was added to used_transactions.purpose check.
-- Safe to re-run.

alter table public.used_transactions drop constraint if exists used_transactions_purpose_check;
alter table public.used_transactions add constraint used_transactions_purpose_check
  check (purpose in ('deposit', 'ad', 'payout', 'ea_subscription', 'ea_beta_balance'));