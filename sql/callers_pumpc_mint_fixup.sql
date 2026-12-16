-- Fix scraped PUMPC mint typo (trailing "c" after "pump") on existing rows.
-- Safe to run once; only touches the bad CA string if still present.

update public.caller_calls
set token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpump'
where token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc';