-- Run once in Supabase SQL Editor if bounty launch hits NOT NULL / CHECK on legacy columns.
-- Safe to re-run.

alter table public.campaigns drop constraint if exists campaigns_allowed_actions_check;

do $$
declare
  _col text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'allowed_actions'
  ) then
    execute 'alter table public.campaigns alter column allowed_actions set default array[]::text[]';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'reward_per_action_usdc'
  ) then
    execute 'alter table public.campaigns alter column reward_per_action_usdc set default 1';
  end if;

  foreach _col in array array['target_tweet_url', 'target_x_handle', 'token_ticker'] loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'campaigns' and column_name = _col
    ) then
      execute format('alter table public.campaigns alter column %I drop not null', _col);
    end if;
  end loop;
end $$;