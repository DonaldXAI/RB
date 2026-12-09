-- Fixes Supabase Security Advisor:
--   "Public Can Execute SECURITY DEFINER Function"
--   "Signed-In Users Can Execute SECURITY DEFINER Function"
-- on public.profiles_block_sensitive_client_update
--
-- This is a TRIGGER function only (not an RPC). Revoking EXECUTE from browser roles
-- does not disable the trigger on profile UPDATE.

revoke all on function public.profiles_block_sensitive_client_update() from public;
revoke all on function public.profiles_block_sensitive_client_update() from anon, authenticated;

-- Ensure service_role can still run the function if your Postgres version requires it
grant execute on function public.profiles_block_sensitive_client_update() to service_role;