-- Optional founder fields for launch form + Telegram bounty broadcasts.
alter table public.campaigns
  add column if not exists promo_ticker text;

alter table public.campaigns
  add column if not exists project_url text;

comment on column public.campaigns.promo_ticker is 'Uppercase symbol without $; used in Telegram funded/low-budget/completed posts.';
comment on column public.campaigns.project_url is 'Optional https project / website link; shown on bounty detail and Telegram posts.';