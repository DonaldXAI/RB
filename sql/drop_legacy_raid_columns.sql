-- Removes legacy engagement-raid columns (NOT whole tables).
-- Safe on empty or migrated bounty DB. Re-run safe (IF EXISTS).
-- Run after: bounty_compliance_overhaul, bounty_web3_categories, greenfield_reset (optional).

-- Keep data in bounty fields before dropping duplicate brief
update public.campaigns
set project_brief = case when coalesce(project_brief, '') = '' then coalesce(brief, '') else project_brief end,
    deliverable_requirements = case
      when coalesce(deliverable_requirements, '') = '' then coalesce(brief, '')
      else deliverable_requirements
    end
where coalesce(brief, '') <> '';

alter table public.campaigns drop column if exists target_tweet_id;
alter table public.campaigns drop column if exists target_tweet_url;
alter table public.campaigns drop column if exists target_username;
alter table public.campaigns drop column if exists ticker_or_hashtag;
alter table public.campaigns drop column if exists brief;

-- submissions: tweet_* still used by apply_verified_raid RPC — do NOT drop here.
-- deliverable_* are the primary proof fields for new UI.