-- With the built-in feeds on by default a first search returns hundreds of
-- postings, most of them weak matches. Start by showing the plausible ones;
-- the minimum can be lowered in the search filters or in Settings.
alter table public.job_preferences alter column min_match_score set default 40;
update public.job_preferences set min_match_score = 40
where min_match_score = 0 and target_countries = '{}' and target_cities = '[]'::jsonb;
