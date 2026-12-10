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