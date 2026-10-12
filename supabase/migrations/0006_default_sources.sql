-- Job search should work without a setup step: every account starts with the
-- built-in job feeds switched on. Feeds that need an API key simply report
-- "not configured" until the key is set. Users can still turn any feed off.

alter table public.job_sources drop constraint job_sources_provider_check;
alter table public.job_sources add constraint job_sources_provider_check
  check (provider in ('greenhouse', 'lever', 'ashby', 'adzuna', 'jooble', 'remotive', 'arbeitnow', 'himalayas', 'jobicy', 'career_page'));

create or replace function public.ensure_default_sources(p_user uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.job_sources (user_id, provider, config_key, config, active)
  select p_user, provider, '', '{}'::jsonb, true
  from unnest(array['himalayas', 'remotive', 'jobicy', 'arbeitnow', 'adzuna', 'jooble']) as provider
  on conflict (user_id, provider, config_key) do nothing;
$$;
revoke execute on function public.ensure_default_sources(uuid) from public, anon, authenticated;
grant execute on function public.ensure_default_sources(uuid) to service_role;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email) values (new.id, coalesce(new.email, ''))
  on conflict (id) do nothing;
  insert into public.job_preferences (user_id) values (new.id)
  on conflict (user_id) do nothing;
  perform public.ensure_default_sources(new.id);
  return new;
end $$;

select public.ensure_default_sources(u.id) from public.users u;

-- Someone who picks a few cities still wants remote roles that are open to
-- anyone, anywhere. On by default; the search filters can turn it off.
alter table public.job_preferences alter column remote_worldwide set default true;
update public.job_preferences set remote_worldwide = true
where remote_worldwide = false and target_countries = '{}' and target_cities = '[]'::jsonb;
