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