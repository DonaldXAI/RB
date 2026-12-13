-- Explicit deny for Early Adopters tables (Supabase advisor: RLS enabled + policy).
-- Run after sql/early_adopters_module.sql. service_role bypasses RLS.

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'ea_payment_intents',
    'ea_webhook_events',
    'ea_applications',
    'ea_tester_profiles',
    'ea_oauth_tokens',
    'ea_founder_subscriptions',
    'ea_founder_reputation',
    'ea_founder_beta_balances',
    'ea_founder_beta_ledger',
    'ea_invites',
    'ea_messages',
    'ea_reports',
    'ea_ratings'
  ]
  loop
    execute format('drop policy if exists client_no_access on public.%I', tbl);
    execute format(
      'create policy client_no_access on public.%I for all to anon, authenticated using (false) with check (false)',
      tbl
    );
  end loop;
end $$;