-- Cherry mini-app identity: stable person id (cherry_id ?? sub from launch token).
-- Idempotent — safe to re-run in Supabase SQL Editor.

alter table public.profiles
  add column if not exists cherry_id text;

comment on column public.profiles.cherry_id is
  'Cherry person id (launch token cherry_id, else sub). Nullable for legacy X-only profiles.';

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;
