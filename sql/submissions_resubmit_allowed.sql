-- Run in Supabase SQL Editor (after bounty_compliance_overhaul.sql).

alter table public.submissions
  add column if not exists resubmit_allowed boolean not null default true;

comment on column public.submissions.resubmit_allowed is
  'When false, POST /api/bounties/resubmit returns 409 for this campaign+raider.';