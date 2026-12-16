-- Restore PUMPC mint after mistaken callers_pumpc_mint_fixup.sql (…pump → …pumpc).
-- Run once if fixup was applied.

update public.caller_calls
set token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc',
    token_symbol = coalesce(token_symbol, 'PUMPC'),
    token_name = coalesce(token_name, 'Pump Classic')
where token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpump'
  and token_symbol = 'PUMPC';