-- Optional: enforce narrow profile reads for authenticated (Lovable Supabase client).
-- Run AFTER security_rls_tighten_launch.sql.
-- UPDATE still allows x_username, wallet_address, display_name, notification_preferences (trigger).

revoke select on table public.profiles from authenticated;

grant select (
  id,
  x_username,
  wallet_address,
  display_name,
  x_followed,
  tg_joined,
  verification_status,
  is_crypto_verified,
  rhive_tier,
  rhive_usd_value,
  rhive_perks_opt_in,
  rhive_tier_checked_at,
  notification_preferences,
  created_at
) on public.profiles to authenticated;

-- Not granted to browser roles (use Render API instead):
-- last_ip, strikes, is_banned, available_usdc, pending_usdc, telegram_user_id,
-- x_followers, x_badge_type, badge_multiplier, raider_tier, total_earned_usdc,
-- referred_by, referral_code, account_age_days, posts_count, ai_verification_notes, rhive_balance