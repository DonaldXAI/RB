-- Bind campaign deposit activation to the founder's linked payout wallet (prevents tx-hash front-running).
-- Safe to re-run: replaces activate_campaign_deposit.

create or replace function public.activate_campaign_deposit(
  p_campaign_id uuid,
  p_founder_id uuid,
  p_tx text,
  p_sender_wallet text,
  p_referral_rate numeric,
  p_platform_fee numeric,
  p_boost_fee numeric,
  p_founder_ip text
) returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  camp public.campaigns%rowtype;
  referrer uuid;
  ref_profile public.profiles%rowtype;
  founder_profile public.profiles%rowtype;
  bonus numeric := 0;
  computed_platform numeric;
  computed_boost numeric;
begin
  select * into camp from public.campaigns where id = p_campaign_id for update;
  if not found then raise exception 'NOT_AWAITING_DEPOSIT'; end if;
  if camp.founder_id <> p_founder_id then raise exception 'NOT_OWNER'; end if;
  if camp.status <> 'awaiting_deposit' then raise exception 'NOT_AWAITING_DEPOSIT'; end if;

  computed_platform := round(camp.total_budget_usdc * 0.10, 6);
  computed_boost := round(coalesce(camp.bundle_boost_fee_usdc, camp.boost_fee_usdc, 0), 6);
  if abs(computed_platform - p_platform_fee) > 0.000001 then raise exception 'BAD_FIELD'; end if;
  if abs(computed_boost - p_boost_fee) > 0.000001 then raise exception 'BAD_FIELD'; end if;

  select * into founder_profile from public.profiles where id = p_founder_id;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  if founder_profile.wallet_address is null or length(trim(founder_profile.wallet_address)) = 0 then
    raise exception 'FOUNDER_WALLET_REQUIRED';
  end if;
  if p_sender_wallet is null or length(trim(p_sender_wallet)) = 0 then
    raise exception 'BAD_FIELD';
  end if;
  if trim(founder_profile.wallet_address) <> trim(p_sender_wallet) then
    raise exception 'DEPOSIT_SENDER_MISMATCH';
  end if;

  insert into public.used_transactions (signature, purpose) values (p_tx, 'deposit');

  update public.campaigns
  set status = 'active',
      remaining_budget_usdc = total_budget_usdc,
      platform_fee_usdc = computed_platform,
      boost_fee_usdc = computed_boost,
      deposit_tx_hash = p_tx
  where id = camp.id;

  if p_founder_ip is not null and length(p_founder_ip) > 0 then
    update public.profiles set last_ip = p_founder_ip where id = p_founder_id;
  end if;

  select referred_by into referrer from public.profiles where id = p_founder_id;
  bonus := round(camp.total_budget_usdc * p_referral_rate, 6);
  if referrer is not null and referrer <> p_founder_id and bonus > 0 then
    select * into ref_profile from public.profiles where id = referrer;
    if ref_profile.wallet_address is not null
      and founder_profile.wallet_address is not null
      and ref_profile.wallet_address = founder_profile.wallet_address then
      return 0;
    end if;
    if ref_profile.last_ip is not null
      and founder_profile.last_ip is not null
      and ref_profile.last_ip = founder_profile.last_ip then
      return 0;
    end if;
    update public.profiles
    set available_usdc = available_usdc + bonus
    where id = referrer;
    return bonus;
  end if;
  return 0;
end;
$$;