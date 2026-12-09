-- Meme/web3 bounty category ids (run once in Supabase SQL Editor).

alter table public.submissions drop constraint if exists submissions_action_type_check;

update public.submissions
set action_type = case action_type
  when 'original_thread_or_article' then 'lore_alpha'
  when 'research_and_translation' then 'lore_alpha'
  when 'creative_media' then 'meme_pack'
  when 'product_testing_feedback' then 'beta_test'
  when 'community_content' then 'custom_task'
  when 'post' then 'lore_alpha'
  when 'quote' then 'lore_alpha'
  when 'reply' then 'custom_task'
  when 'repost' then 'custom_task'
  when 'follow' then 'custom_task'
  else action_type
end;

update public.submissions
set action_type = 'custom_task'
where action_type is null
   or action_type not in ('meme_pack', 'lore_alpha', 'short_video', 'beta_test', 'custom_task');

alter table public.submissions add constraint submissions_action_type_check
  check (action_type in (
    'meme_pack',
    'lore_alpha',
    'short_video',
    'beta_test',
    'custom_task'
  ));

-- Remap campaign payout keys in base_rates JSON (merge legacy keys into new).
do $$
declare
  row record;
  old jsonb;
  meme numeric;
  lore numeric;
  video numeric;
  beta numeric;
  custom numeric;
  new_rates jsonb;
begin
  for row in select id, base_rates from public.campaigns loop
    old := coalesce(row.base_rates, '{}'::jsonb);
    meme := greatest(
      coalesce((old ->> 'meme_pack')::numeric, 0),
      coalesce((old ->> 'creative_media')::numeric, 0)
    );
    lore := greatest(
      coalesce((old ->> 'lore_alpha')::numeric, 0),
      coalesce((old ->> 'original_thread_or_article')::numeric, 0),
      coalesce((old ->> 'research_and_translation')::numeric, 0)
    );
    video := greatest(
      coalesce((old ->> 'short_video')::numeric, 0),
      0
    );
    beta := greatest(
      coalesce((old ->> 'beta_test')::numeric, 0),
      coalesce((old ->> 'product_testing_feedback')::numeric, 0)
    );
    custom := greatest(
      coalesce((old ->> 'custom_task')::numeric, 0),
      coalesce((old ->> 'community_content')::numeric, 0)
    );
    new_rates := '{}'::jsonb;
    if meme > 0 then new_rates := new_rates || jsonb_build_object('meme_pack', meme); end if;
    if lore > 0 then new_rates := new_rates || jsonb_build_object('lore_alpha', lore); end if;
    if video > 0 then new_rates := new_rates || jsonb_build_object('short_video', video); end if;
    if beta > 0 then new_rates := new_rates || jsonb_build_object('beta_test', beta); end if;
    if custom > 0 then new_rates := new_rates || jsonb_build_object('custom_task', custom); end if;
    update public.campaigns set base_rates = new_rates where id = row.id;
  end loop;
end $$;