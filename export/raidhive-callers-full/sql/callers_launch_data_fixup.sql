-- One-time data fixes after launch seed. Run in Supabase SQL Editor.

-- 1) Remove internal research notes from public bios (unclaimed tracked callers)
update public.callers
   set bio = null
 where is_demo = false
   and profile_id is null;

-- 2) Wrong UEI CA (keep pump mint from post); remove wrong row if both exist
delete from public.caller_calls
 where post_url = 'https://x.com/sa13sami2/status/2130671837692543120'
   and token_ca = 'EqGESWHrH8bcDnQTjZHz91cjAsavpWfxaedzFF6whvie';

update public.caller_calls
   set token_ca = '9djms1XRzFfGYBbZAnBKHtFHemJtmat9DDq2N4rZpump',
       token_symbol = 'UEI',
       token_name = 'Universal Epic Income'
 where post_url = 'https://x.com/sa13sami2/status/2130671837692543120';

-- 3) Re-open tracking so price cron revisits seeded calls
update public.caller_calls
   set tracking_status = 'tracking'
 where is_demo = false
   and moderation_status = 'published'
   and bond_tx_signature like 'launchseed%';

-- 4) Missing ZEALOT TRANSLAN entry (post 2132904749477384346) if absent
insert into public.caller_calls (
  caller_id, token_ca, token_symbol, token_name, post_url, called_at,
  entry_mc, peak_mc, current_mc, quality_passed, is_high_risk,
  moderation_status, tracking_status, bond_tx_signature, bond_status, is_demo
)
select c.id,
  '3z4PZVJVuWh8bJLYd5SVAeEw9PJVjnxokFNH9kWJyghf', 'TRANSLAN', 'Translan',
  'https://x.com/ZEALOT_Sol1/status/2132904749477384346', '2026-12-15T18:24:54.000Z'::timestamptz,
  1, 1, 1, true, false,
  'published', 'tracking', 'launchseed2132904749477384346000000000000000000000000000000000000000', 'returned', false
from public.callers c
where c.handle = 'zealot_sol1' and c.is_demo = false
and not exists (
  select 1 from public.caller_calls x
  where x.post_url = 'https://x.com/ZEALOT_Sol1/status/2132904749477384346'
);