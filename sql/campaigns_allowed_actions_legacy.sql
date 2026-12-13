-- Legacy engagement-era column still NOT NULL on some DBs. App sets allowed_actions on launch;
-- run once in Supabase for a default + backfill from base_rates keys.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'allowed_actions'
  ) then
    raise notice 'campaigns.allowed_actions not present — skip';
    return;
  end if;

  execute 'alter table public.campaigns alter column allowed_actions set default array[]::text[]';
end $$;