-- Four more built-in job boards: Remote OK, We Work Remotely, Working Nomads and The Muse.

alter table public.job_sources drop constraint job_sources_provider_check;
alter table public.job_sources add constraint job_sources_provider_check
  check (provider in (
    'greenhouse', 'lever', 'ashby', 'adzuna', 'jooble', 'remotive', 'arbeitnow', 'himalayas', 'jobicy',
    'hn_hiring', 'remoteok', 'weworkremotely', 'workingnomads', 'themuse', 'career_page'
  ));

create or replace function public.ensure_default_sources(p_user uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.job_sources (user_id, provider, config_key, config, active)
  select p_user, provider, '', '{}'::jsonb, true
  from unnest(array[
    'himalayas', 'hn_hiring', 'remoteok', 'weworkremotely', 'workingnomads', 'remotive', 'jobicy', 'themuse',
    'arbeitnow', 'adzuna', 'jooble'
  ]) as provider
  on conflict (user_id, provider, config_key) do nothing;
$$;

select public.ensure_default_sources(u.id) from public.users u;
