-- Permanent short referral codes (?ref=abc12xyz). Safe to re-run.

alter table public.profiles add column if not exists referral_code text;

create unique index if not exists profiles_referral_code_uidx
  on public.profiles (referral_code)
  where referral_code is not null;

alter table public.profiles drop constraint if exists profiles_referral_code_format;
alter table public.profiles add constraint profiles_referral_code_format
  check (
    referral_code is null
    or (
      char_length(referral_code) between 6 and 20
      and referral_code ~ '^[a-zA-Z0-9_-]+$'
    )
  );