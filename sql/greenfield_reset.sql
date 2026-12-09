-- =============================================================================
-- GREENFIELD RESET — only when you have NO real users, balances, or payout history.
-- Result: empty tables, no auth users, no legacy raid columns on campaigns.
--
-- Supabase SQL Editor: run this entire script once, then confirm Table Editor shows 0 rows.
-- =============================================================================

begin;

truncate table
  public.submissions,
  public.payout_requests,
  public.saved_campaigns,
  public.campaign_drafts,
  public.campaigns,
  public.ad_banner_bookings,
  public.used_transactions,
  public.admin_nonces,
  public.admin_audit_logs,
  public.profiles
restart identity cascade;

do $$
begin
  if to_regclass('public.rhive_buyback_receipts') is not null then
    execute 'truncate table public.rhive_buyback_receipts restart identity cascade';
  end if;
  if to_regclass('public.campaign_templates') is not null then
    execute 'truncate table public.campaign_templates restart identity cascade';
  end if;
  if to_regclass('public.notification_preferences') is not null then
    execute 'truncate table public.notification_preferences restart identity cascade';
  end if;
end $$;

delete from auth.users;

alter table public.campaigns drop column if exists target_tweet_id;
alter table public.campaigns drop column if exists target_tweet_url;
alter table public.campaigns drop column if exists target_username;

commit;

-- Optional: re-apply payout + submission rules (same file you use for bounty launch).
-- Run sql/bounty_compliance_overhaul.sql in a second query if functions/constraints were ever broken.