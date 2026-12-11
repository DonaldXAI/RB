-- Only count ad stats for live (active) homepage banners.
-- Must match return type already in Supabase (bigint).
create or replace function public.bump_ad_stat(p_id uuid, p_field text) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  total bigint;
begin
  if p_field = 'impressions' then
    update public.ad_banner_bookings
    set impressions = impressions + 1
    where id = p_id and status = 'active'
    returning impressions into total;
  elsif p_field = 'clicks' then
    update public.ad_banner_bookings
    set clicks = clicks + 1
    where id = p_id and status = 'active'
    returning clicks into total;
  else
    raise exception 'BAD_FIELD';
  end if;

  if not found then raise exception 'AD_NOT_FOUND'; end if;
  return total;
end;
$$;