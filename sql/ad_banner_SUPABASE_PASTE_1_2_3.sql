-- =============================================================================
-- PASTE THIS ENTIRE FILE INTO SUPABASE SQL EDITOR (one run).
-- Prerequisite: sql/ad_banner_three_visible.sql already applied.
-- =============================================================================

-- ########## 1/3 ad_banner_addons.sql ##########

-- Homepage ad banner: optional reach add-ons (Telegram / X spotlight + pin).
-- Run once in Supabase SQL Editor after ad_banner_three_visible.sql.

alter table public.ad_banner_bookings
  add column if not exists addons jsonb not null default '[]'::jsonb;

alter table public.ad_banner_bookings
  add column if not exists addon_fulfillment jsonb not null default '{}'::jsonb;

alter table public.ad_banner_bookings
  add column if not exists tg_channel_promo_at timestamptz;

drop function if exists public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text);

create or replace function public.confirm_ad_banner_booking(
  p_reservation_id uuid,
  p_user_id uuid,
  p_headline text,
  p_image_url text,
  p_target_url text,
  p_tx_signature text,
  p_price_usdc numeric default 100,
  p_addons jsonb default '[]'::jsonb,
  p_addon_fulfillment jsonb default '{}'::jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking public.ad_banner_bookings%rowtype;
  active_count integer;
  queue_count integer;
  latest timestamptz;
  price numeric := greatest(coalesce(p_price_usdc, 100), 100);
begin
  perform pg_advisory_xact_lock(8142001);

  select * into booking
  from public.ad_banner_bookings
  where id = p_reservation_id
    and user_id = p_user_id
    and status = 'reserved'
  for update;

  if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
  if booking.expires_at is null or booking.expires_at <= now() then raise exception 'RESERVATION_EXPIRED'; end if;

  insert into public.used_transactions (signature, purpose) values (p_tx_signature, 'ad');

  select count(*) into active_count from public.ad_banner_bookings where status = 'active';
  select count(*) into queue_count from public.ad_banner_bookings where status = 'queued';

  if active_count < 3 then
    update public.ad_banner_bookings
    set headline = p_headline,
        image_url = p_image_url,
        target_url = p_target_url,
        tx_signature = p_tx_signature,
        status = 'active',
        expires_at = null,
        price_usdc = price,
        addons = coalesce(p_addons, '[]'::jsonb),
        addon_fulfillment = coalesce(p_addon_fulfillment, '{}'::jsonb),
        starts_at = now(),
        ends_at = now() + interval '24 hours'
    where id = booking.id;
  elsif queue_count < 3 then
    select max(ends_at) into latest
    from public.ad_banner_bookings
    where status in ('active', 'queued');

    update public.ad_banner_bookings
    set headline = p_headline,
        image_url = p_image_url,
        target_url = p_target_url,
        tx_signature = p_tx_signature,
        status = 'queued',
        expires_at = null,
        price_usdc = price,
        addons = coalesce(p_addons, '[]'::jsonb),
        addon_fulfillment = coalesce(p_addon_fulfillment, '{}'::jsonb),
        starts_at = coalesce(latest, now()),
        ends_at = coalesce(latest, now()) + interval '24 hours'
    where id = booking.id;
  else
    raise exception 'AD_SLOTS_FULL';
  end if;

  return booking.id;
end;
$$;

revoke all on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb) from public;
grant execute on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb) to service_role;

-- ########## 2/3 ad_banner_scheduling.sql ##########

-- UTC calendar booking: up to 3 banner starts per day, pick a day within today .. today+6.
-- Run after ad_banner_three_visible.sql (and ad_banner_addons.sql if applied).

alter table public.ad_banner_bookings
  add column if not exists starts_on date;

create index if not exists ad_banner_starts_on_idx
  on public.ad_banner_bookings (starts_on, status);

drop function if exists public.reserve_ad_banner_slot(uuid);
drop function if exists public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text);
drop function if exists public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb);

create or replace function public.ad_banner_starts_on_count(p_start_date date) returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer
  from public.ad_banner_bookings b
  where b.starts_on = p_start_date
    and (
      b.status in ('active', 'queued', 'scheduled')
      or (b.status = 'reserved' and b.expires_at is not null and b.expires_at > now())
    );
$$;

create or replace function public.reserve_ad_banner_slot(
  p_user_id uuid,
  p_start_date date
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking_id uuid;
  utc_today date := (timezone('utc', now()))::date;
  max_date date := utc_today + 6;
  day_count integer;
  slot_start timestamptz;
  slot_end timestamptz;
begin
  if p_start_date is null then
    raise exception 'START_DATE_REQUIRED';
  end if;
  if p_start_date < utc_today or p_start_date > max_date then
    raise exception 'AD_DATE_OUT_OF_RANGE';
  end if;

  perform pg_advisory_xact_lock(8142001);

  select public.ad_banner_starts_on_count(p_start_date) into day_count;
  if day_count >= 3 then
    raise exception 'AD_DAY_FULL';
  end if;

  if exists (
    select 1 from public.ad_banner_bookings
    where status = 'reserved'
      and expires_at is not null
      and expires_at > now()
      and user_id <> p_user_id
  ) then
    raise exception 'RESERVATION_IN_USE';
  end if;

  if exists (
    select 1 from public.ad_banner_bookings
    where user_id = p_user_id
      and status = 'reserved'
      and expires_at is not null
      and expires_at > now()
      and starts_on = p_start_date
  ) then
    select id into booking_id
    from public.ad_banner_bookings
    where user_id = p_user_id
      and status = 'reserved'
      and expires_at > now()
      and starts_on = p_start_date
    order by created_at desc
    limit 1;
    return booking_id;
  end if;

  slot_start := (p_start_date::timestamp at time zone 'UTC');
  slot_end := slot_start + interval '24 hours';

  insert into public.ad_banner_bookings (
    user_id, status, expires_at, starts_on, starts_at, ends_at, price_usdc
  ) values (
    p_user_id,
    'reserved',
    now() + interval '15 minutes',
    p_start_date,
    slot_start,
    slot_end,
    100
  ) returning id into booking_id;

  return booking_id;
end;
$$;

create or replace function public.confirm_ad_banner_booking(
  p_reservation_id uuid,
  p_user_id uuid,
  p_headline text,
  p_image_url text,
  p_target_url text,
  p_tx_signature text,
  p_price_usdc numeric default 100,
  p_addons jsonb default '[]'::jsonb,
  p_addon_fulfillment jsonb default '{}'::jsonb,
  p_start_date date default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking public.ad_banner_bookings%rowtype;
  active_count integer;
  slot_start timestamptz;
  slot_end timestamptz;
  day_count integer;
  price numeric := greatest(coalesce(p_price_usdc, 100), 100);
  new_status text;
begin
  perform pg_advisory_xact_lock(8142001);

  select * into booking
  from public.ad_banner_bookings
  where id = p_reservation_id
    and user_id = p_user_id
    and status = 'reserved'
  for update;

  if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
  if booking.expires_at is null or booking.expires_at <= now() then raise exception 'RESERVATION_EXPIRED'; end if;
  if booking.starts_on is null then raise exception 'START_DATE_REQUIRED'; end if;
  if p_start_date is not null and p_start_date <> booking.starts_on then
    raise exception 'START_DATE_MISMATCH';
  end if;

  select count(*)::integer into day_count
  from public.ad_banner_bookings b
  where b.starts_on = booking.starts_on
    and b.id <> booking.id
    and (
      b.status in ('active', 'queued', 'scheduled')
      or (b.status = 'reserved' and b.expires_at is not null and b.expires_at > now())
    );
  if day_count >= 3 then
    raise exception 'AD_DAY_FULL';
  end if;

  slot_start := (booking.starts_on::timestamp at time zone 'UTC');
  slot_end := slot_start + interval '24 hours';

  insert into public.used_transactions (signature, purpose) values (p_tx_signature, 'ad');

  select count(*) into active_count from public.ad_banner_bookings where status = 'active';

  if slot_start > now() then
    new_status := 'scheduled';
  elsif active_count < 3 then
    new_status := 'active';
  else
    new_status := 'queued';
  end if;

  update public.ad_banner_bookings
  set headline = p_headline,
      image_url = p_image_url,
      target_url = p_target_url,
      tx_signature = p_tx_signature,
      status = new_status,
      expires_at = null,
      price_usdc = price,
      addons = coalesce(p_addons, '[]'::jsonb),
      addon_fulfillment = coalesce(p_addon_fulfillment, '{}'::jsonb),
      starts_at = slot_start,
      ends_at = slot_end
  where id = booking.id;

  return booking.id;
end;
$$;

revoke all on function public.ad_banner_starts_on_count(date) from public;
revoke all on function public.reserve_ad_banner_slot(uuid, date) from public;
revoke all on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb, date) from public;

grant execute on function public.ad_banner_starts_on_count(date) to service_role;
grant execute on function public.reserve_ad_banner_slot(uuid, date) to service_role;
grant execute on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb, date) to service_role;

-- ########## 3/3 ad_banner_scheduled_status.sql ##########

-- Future paid banners use status `scheduled` until starts_at (UTC midnight).
-- Run after ad_banner_scheduling.sql.

alter table public.ad_banner_bookings drop constraint if exists ad_banner_bookings_status_check;
alter table public.ad_banner_bookings add constraint ad_banner_bookings_status_check
  check (status in ('active', 'queued', 'scheduled', 'completed', 'refunded', 'reserved', 'expired'));

update public.ad_banner_bookings
set status = 'scheduled'
where status = 'queued'
  and starts_at > now()
  and headline is not null;

create or replace function public.ad_banner_starts_on_count(p_start_date date) returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer
  from public.ad_banner_bookings b
  where b.starts_on = p_start_date
    and (
      b.status in ('active', 'queued', 'scheduled')
      or (b.status = 'reserved' and b.expires_at is not null and b.expires_at > now())
    );
$$;

drop function if exists public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb, date);

create or replace function public.confirm_ad_banner_booking(
  p_reservation_id uuid,
  p_user_id uuid,
  p_headline text,
  p_image_url text,
  p_target_url text,
  p_tx_signature text,
  p_price_usdc numeric default 100,
  p_addons jsonb default '[]'::jsonb,
  p_addon_fulfillment jsonb default '{}'::jsonb,
  p_start_date date default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking public.ad_banner_bookings%rowtype;
  active_count integer;
  slot_start timestamptz;
  slot_end timestamptz;
  day_count integer;
  price numeric := greatest(coalesce(p_price_usdc, 100), 100);
  new_status text;
begin
  perform pg_advisory_xact_lock(8142001);

  select * into booking
  from public.ad_banner_bookings
  where id = p_reservation_id
    and user_id = p_user_id
    and status = 'reserved'
  for update;

  if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
  if booking.expires_at is null or booking.expires_at <= now() then raise exception 'RESERVATION_EXPIRED'; end if;
  if booking.starts_on is null then raise exception 'START_DATE_REQUIRED'; end if;
  if p_start_date is not null and p_start_date <> booking.starts_on then
    raise exception 'START_DATE_MISMATCH';
  end if;

  select count(*)::integer into day_count
  from public.ad_banner_bookings b
  where b.starts_on = booking.starts_on
    and b.id <> booking.id
    and (
      b.status in ('active', 'queued', 'scheduled')
      or (b.status = 'reserved' and b.expires_at is not null and b.expires_at > now())
    );
  if day_count >= 3 then
    raise exception 'AD_DAY_FULL';
  end if;

  slot_start := (booking.starts_on::timestamp at time zone 'UTC');
  slot_end := slot_start + interval '24 hours';

  insert into public.used_transactions (signature, purpose) values (p_tx_signature, 'ad');

  select count(*) into active_count from public.ad_banner_bookings where status = 'active';

  if slot_start > now() then
    new_status := 'scheduled';
  elsif active_count < 3 then
    new_status := 'active';
  else
    new_status := 'queued';
  end if;

  update public.ad_banner_bookings
  set headline = p_headline,
      image_url = p_image_url,
      target_url = p_target_url,
      tx_signature = p_tx_signature,
      status = new_status,
      expires_at = null,
      price_usdc = price,
      addons = coalesce(p_addons, '[]'::jsonb),
      addon_fulfillment = coalesce(p_addon_fulfillment, '{}'::jsonb),
      starts_at = slot_start,
      ends_at = slot_end
  where id = booking.id;

  return booking.id;
end;
$$;

revoke all on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb, date) from public;
grant execute on function public.confirm_ad_banner_booking(uuid, uuid, text, text, text, text, numeric, jsonb, jsonb, date) to service_role;