-- Pause old engagement-style campaigns (follow/repost pools, target tweet raids).
-- Run after sql/bounty_compliance_overhaul.sql (safe to re-run).

do $$
declare
  rates_col text;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'base_rates'
  ) then
    rates_col := 'base_rates';
  elsif exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'action_rewards'
  ) then
    rates_col := 'action_rewards';
  else
    raise notice 'campaigns has no base_rates/action_rewards column — skipping engagement key check';
    rates_col := null;
  end if;

  if rates_col is not null then
    execute format($sql$
      update public.campaigns
      set status = 'paused'
      where status in ('active', 'awaiting_deposit')
        and coalesce(%I, '{}'::jsonb) ?| array['follow', 'repost', 'reply', 'quote', 'post']
    $sql$, rates_col);
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'target_tweet_id'
  ) then
    update public.campaigns
    set status = 'paused'
    where status in ('active', 'awaiting_deposit')
      and nullif(trim(target_tweet_id), '') is not null;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'target_tweet_url'
  ) then
    update public.campaigns
    set status = 'paused'
    where status in ('active', 'awaiting_deposit')
      and nullif(trim(target_tweet_url), '') is not null;
  end if;
end $$;