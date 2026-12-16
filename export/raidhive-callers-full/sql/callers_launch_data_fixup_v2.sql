-- DEPRECATED — do not run. The $1 MC reset below hides launch calls from feeds until re-priced.
-- Use Birdeye reconcile + sql/callers_industry_rules_v7.sql instead.
-- After deploying strict per-CA Dex + reconcile. Run once in Supabase.

-- Hide Anna — posts deleted/hidden on X
update public.callers set is_hidden = true where handle = 'annatrader22' and is_demo = false;

update public.caller_calls
   set moderation_status = 'rejected', reject_reason = 'source_removed'
 where caller_id in (select id from public.callers where handle = 'annatrader22')
   and is_demo = false;

-- Ensure sa13sami2 UEI call exists (correct pump CA)
insert into public.caller_calls (
  caller_id, token_ca, token_symbol, token_name, post_url, called_at,
  entry_mc, peak_mc, current_mc, quality_passed, is_high_risk,
  moderation_status, tracking_status, bond_tx_signature, bond_status, is_demo
)
select c.id,
  '9djms1XRzFfGYBbZAnBKHtFHemJtmat9DDq2N4rZpump', 'UEI', 'Universal Epic Income',
  'https://x.com/sa13sami2/status/2130671837692543120', '2026-12-09T14:32:06.000Z'::timestamptz,
  1, 1, 1, true, false,
  'published', 'tracking', 'launchseed213067183769254312000000000000000000000000000000000000000', 'returned', false
from public.callers c
where c.handle = 'sa13sami2' and c.is_demo = false
and not exists (
  select 1 from public.caller_calls x
  where x.post_url = 'https://x.com/sa13sami2/status/2130671837692543120'
    and x.moderation_status = 'published'
);

-- Reset corrupted MC/symbol rows so reconcile can refetch by token_ca only
update public.caller_calls
   set entry_mc = 1, peak_mc = 1, current_mc = 1,
       is_win = false, win_eligible_since = null,
       tracking_status = 'tracking'
 where is_demo = false
   and moderation_status = 'published'
   and bond_tx_signature like 'launchseed%';