-- Cherry mini-app identity + client-write lock (must match sql/profiles_cherry_id.sql).
-- Idempotent — safe for supabase db push and SQL Editor re-runs.

alter table public.profiles
  add column if not exists cherry_id text;

comment on column public.profiles.cherry_id is
  'Cherry person id (launch token cherry_id, else sub). Nullable for legacy X-only profiles. Server-only — never client-writable.';

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;

-- Dedicated guard (avoids rewriting the large profiles_block_sensitive_client_update body).
create or replace function public.profiles_block_cherry_id_client_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  if current_setting('request.jwt.claim.role', true) = 'service_role' then
    return new;
  end if;
  if new.cherry_id is distinct from old.cherry_id then
    raise exception 'FORBIDDEN';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_block_cherry_id_client_update on public.profiles;
create trigger profiles_block_cherry_id_client_update
  before update on public.profiles
  for each row execute function public.profiles_block_cherry_id_client_update();

revoke all on function public.profiles_block_cherry_id_client_update() from public, anon, authenticated;
grant execute on function public.profiles_block_cherry_id_client_update() to service_role;

-- Column privilege: authenticated/anon cannot UPDATE cherry_id even with table-level UPDATE.
revoke update (cherry_id) on table public.profiles from public, anon, authenticated;
