-- High-value bounty pools: admin compliance review before deposit.
-- Run once in Supabase SQL Editor.

alter table public.campaigns add column if not exists admin_compliance_reviewed_at timestamptz;
alter table public.campaigns add column if not exists admin_compliance_rejection_reason text;

alter table public.campaigns drop constraint if exists campaigns_status_check;
alter table public.campaigns add constraint campaigns_status_check
  check (status in (
    'awaiting_deposit',
    'pending_admin_review',
    'active',
    'paused',
    'hidden',
    'expired',
    'refund_queued',
    'completed'
  ));