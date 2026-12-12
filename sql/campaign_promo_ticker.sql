-- Optional founder fields for launch form + Telegram bounty broadcasts.
alter table public.campaigns
  add column if not exists promo_ticker text;

alter table public.campaigns
  add column if not exists project_url text;

comment on column public.campaigns.promo_ticker is 'Uppercase symbol without $; used in Telegram funded/low-budget/completed posts.';
comment on column public.campaigns.project_url is 'Optional https project / website link; shown on bounty detail and Telegram posts.';

alter table public.campaigns
  add column if not exists founder_extend_count integer not null default 0;

alter table public.campaigns
  drop constraint if exists campaigns_founder_extend_count_check;

alter table public.campaigns
  add constraint campaigns_founder_extend_count_check check (founder_extend_count >= 0);

comment on column public.campaigns.founder_extend_count is 'Times founder extended an ended pool with remaining budget (max 2 per policy).';