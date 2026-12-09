-- RaidHive: engagement raids -> compliant creator bounties (run in Supabase SQL editor).
-- Safe to re-run after a partial failure (idempotent where possible).

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_telegram_joined'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'tg_joined'
  ) then
    alter table public.profiles rename column is_telegram_joined to tg_joined;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 1. Campaign bounty fields
-- -----------------------------------------------------------------------------
alter table public.campaigns add column if not exists project_brief text not null default '';
alter table public.campaigns add column if not exists deliverable_requirements text not null default '';
alter table public.campaigns add column if not exists requires_x_post boolean not null default false;
alter table public.campaigns add column if not exists disclosure_required boolean not null default true;
alter table public.campaigns add column if not exists compliance_acknowledged_at timestamptz;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'brief'
  ) then
    update public.campaigns
    set project_brief = case when project_brief = '' then coalesce(brief, '') else project_brief end,
        deliverable_requirements = case
          when deliverable_requirements = '' then coalesce(brief, '')
          else deliverable_requirements
        end
    where project_brief = '' or deliverable_requirements = '';
  elsif exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'instructions'
  ) then
    update public.campaigns
    set project_brief = case when project_brief = '' then coalesce(instructions, '') else project_brief end,
        deliverable_requirements = case
          when deliverable_requirements = '' then coalesce(instructions, '')
          else deliverable_requirements
        end
    where project_brief = '' or deliverable_requirements = '';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Submission deliverable columns (before action_type migration)
-- -----------------------------------------------------------------------------
alter table public.submissions add column if not exists deliverable_url text;
alter table public.submissions add column if not exists deliverable_text text;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'submissions' and column_name = 'tweet_url'
  ) then
    update public.submissions
    set deliverable_url = coalesce(deliverable_url, nullif(tweet_url, ''))
    where deliverable_url is null;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'submissions' and column_name = 'tweet_text'
  ) then
    update public.submissions
    set deliverable_text = coalesce(nullif(deliverable_text, ''), nullif(tweet_text, ''))
    where deliverable_text is null or deliverable_text = '';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Remap legacy engagement action_type values (required before new CHECK)
-- -----------------------------------------------------------------------------
alter table public.submissions drop constraint if exists submissions_action_type_check;

-- Legacy engagement + generic bounty types -> web3 categories (see bounty_web3_categories.sql for full remap).
update public.submissions
set action_type = case action_type
  when 'post' then 'lore_alpha'
  when 'quote' then 'lore_alpha'
  when 'reply' then 'custom_task'
  when 'repost' then 'custom_task'
  when 'follow' then 'custom_task'
  when 'original_thread_or_article' then 'lore_alpha'
  when 'creative_media' then 'meme_pack'
  when 'product_testing_feedback' then 'beta_test'
  when 'research_and_translation' then 'lore_alpha'
  when 'community_content' then 'custom_task'
  else action_type
end;

update public.submissions
set action_type = 'custom_task'
where action_type is null
   or action_type not in (
     'meme_pack',
     'lore_alpha',
     'short_video',
     'beta_test',
     'custom_task'
   );

alter table public.submissions add constraint submissions_action_type_check
  check (action_type in (
    'meme_pack',
    'lore_alpha',
    'short_video',
    'beta_test',
    'custom_task'
  ));

-- -----------------------------------------------------------------------------
-- 4. Payout RPCs — no X follow / Telegram subscribe gate (wallet + balance only)
-- -----------------------------------------------------------------------------
create or replace function public.queue_raider_payout(
  p_user_id uuid,
  p_gross numeric,
  p_gas numeric,
  p_net numeric,
  p_wallet text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  prof public.profiles%rowtype;
  request_id uuid;
begin
  select * into prof from public.profiles where id = p_user_id for update;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  if prof.is_banned then raise exception 'BANNED'; end if;
  if prof.strikes >= 3 then raise exception 'TOO_MANY_STRIKES'; end if;
  if prof.available_usdc < p_gross then raise exception 'INSUFFICIENT_AVAILABLE'; end if;
  if p_net <= 0 then raise exception 'NET_NOT_POSITIVE'; end if;

  update public.profiles set available_usdc = available_usdc - p_gross where id = p_user_id;

  insert into public.payout_requests (
    user_id, request_type, gross_amount_usdc, gas_fee_usdc, net_amount_usdc,
    destination_wallet, status
  ) values (
    p_user_id, 'raider_payout', p_gross, p_gas, p_net, p_wallet, 'queued'
  ) returning id into request_id;

  return request_id;
end;
$$;

create or replace function public.atomic_request_payout(
  p_user_id uuid,
  p_amount_usdc numeric,
  p_destination_wallet text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  prof public.profiles%rowtype;
  request_id uuid;
  gas_fee numeric := 0.15;
  net_amount numeric;
begin
  if p_amount_usdc < 2 then raise exception 'NET_NOT_POSITIVE'; end if;

  select * into prof from public.profiles where id = p_user_id for update;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  if prof.is_banned then raise exception 'BANNED'; end if;
  if prof.strikes >= 3 then raise exception 'TOO_MANY_STRIKES'; end if;
  if prof.available_usdc < p_amount_usdc then raise exception 'INSUFFICIENT_AVAILABLE'; end if;

  net_amount := round(p_amount_usdc - gas_fee, 6);
  if net_amount <= 0 then raise exception 'NET_NOT_POSITIVE'; end if;

  update public.profiles set available_usdc = available_usdc - p_amount_usdc where id = p_user_id;

  insert into public.payout_requests (
    user_id, request_type, gross_amount_usdc, gas_fee_usdc, net_amount_usdc,
    destination_wallet, status
  ) values (
    p_user_id, 'raider_payout', p_amount_usdc, gas_fee, net_amount, p_destination_wallet, 'queued'
  ) returning id into request_id;

  return request_id;
end;
$$;

grant execute on function public.queue_raider_payout(uuid, numeric, numeric, numeric, text) to service_role;
grant execute on function public.atomic_request_payout(uuid, numeric, text) to service_role;