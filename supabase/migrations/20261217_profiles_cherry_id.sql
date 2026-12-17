-- Column + index only. Full client-write lock (dedicated trigger + REVOKE) is in
-- sql/profiles_cherry_id.sql — run that file in the Supabase SQL Editor for deploy.

alter table public.profiles
  add column if not exists cherry_id text;

comment on column public.profiles.cherry_id is
  'Cherry person id (launch token cherry_id, else sub). Nullable for legacy X-only profiles. Server-only — never client-writable.';

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;
