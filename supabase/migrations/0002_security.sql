-- Row-level security and privileges.
-- Model: `authenticated` may read its own rows everywhere, and may write only
-- the columns a person legitimately edits. Anything with an invariant
-- (application status, send results, queue state, tokens) is written by
-- SECURITY DEFINER functions in 0003 or by the service role in the worker.

alter table public.users enable row level security;
alter table public.resumes enable row level security;
alter table public.candidate_profiles enable row level security;
alter table public.job_preferences enable row level security;
alter table public.job_sources enable row level security;
alter table public.jobs enable row level security;
alter table public.job_matches enable row level security;
alter table public.application_records enable row level security;
alter table public.application_events enable row level security;
alter table public.application_emails enable row level security;
alter table public.application_form_runs enable row level security;
alter table public.approved_answers enable row level security;
alter table public.automation_batches enable row level security;
alter table public.automation_batch_items enable row level security;
alter table public.integration_connections enable row level security;
alter table public.integration_secrets enable row level security;
alter table public.discovery_runs enable row level security;
alter table public.audit_logs enable row level security;
alter table public.rate_limits enable row level security;
alter table public.application_status_transitions enable row level security;

-- Start from nothing, then grant deliberately.
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- users
grant select on public.users to authenticated;
create policy users_select_own on public.users for select to authenticated
  using (id = (select auth.uid()));

-- resumes
grant select, insert, update, delete on public.resumes to authenticated;
create policy resumes_own on public.resumes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- candidate_profiles
grant select, insert, update, delete on public.candidate_profiles to authenticated;
create policy candidate_profiles_own on public.candidate_profiles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- job_preferences
grant select, insert, update on public.job_preferences to authenticated;
create policy job_preferences_own on public.job_preferences for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- job_sources (sync_state/health columns are worker-owned)
grant select, insert, delete on public.job_sources to authenticated;
grant update (display_name, config, active) on public.job_sources to authenticated;
create policy job_sources_own on public.job_sources for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- jobs: readable only once the user has a match row for it
grant select on public.jobs to authenticated;
create policy jobs_select_matched on public.jobs for select to authenticated
  using (
    exists (
      select 1 from public.job_matches m
      where m.job_id = jobs.id and m.user_id = (select auth.uid())
    )
    or exists (
      select 1 from public.job_matches m
      where m.job_id = jobs.duplicate_of and m.user_id = (select auth.uid())
    )
  );

-- job_matches: users change only their own flags, never the score
grant select on public.job_matches to authenticated;
grant update (feedback, saved, excluded, applied_elsewhere) on public.job_matches to authenticated;
create policy job_matches_select_own on public.job_matches for select to authenticated
  using (user_id = (select auth.uid()));
create policy job_matches_update_own on public.job_matches for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- application_records: read-only for users; cover letter/notes/resume are editable
grant select on public.application_records to authenticated;
grant update (cover_letter, notes, resume_id) on public.application_records to authenticated;
create policy application_records_select_own on public.application_records for select to authenticated
  using (user_id = (select auth.uid()));
create policy application_records_update_own on public.application_records for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select on public.application_events to authenticated;
create policy application_events_select_own on public.application_events for select to authenticated
  using (user_id = (select auth.uid()));

-- application_emails: content is editable only while the message is a draft
-- or has definitively failed; send state is never client-writable.
grant select on public.application_emails to authenticated;
grant update (recipient, subject, body, attachment_resume_id, edited_by_user)
  on public.application_emails to authenticated;
create policy application_emails_select_own on public.application_emails for select to authenticated
  using (user_id = (select auth.uid()));
create policy application_emails_update_draft on public.application_emails for update to authenticated
  using (user_id = (select auth.uid()) and send_status in ('draft', 'failed'))
  with check (user_id = (select auth.uid()) and send_status in ('draft', 'failed'));

grant select on public.application_form_runs to authenticated;
create policy application_form_runs_select_own on public.application_form_runs for select to authenticated
  using (user_id = (select auth.uid()));

-- approved_answers
grant select, insert, update, delete on public.approved_answers to authenticated;
create policy approved_answers_own on public.approved_answers for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- batches + items: read-only for users
grant select on public.automation_batches to authenticated;
create policy automation_batches_select_own on public.automation_batches for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.automation_batch_items to authenticated;
create policy automation_batch_items_select_own on public.automation_batch_items for select to authenticated
  using (user_id = (select auth.uid()));

-- integrations: metadata readable, secrets never (no policy, no grant)
grant select on public.integration_connections to authenticated;
create policy integration_connections_select_own on public.integration_connections for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.discovery_runs to authenticated;
create policy discovery_runs_select_own on public.discovery_runs for select to authenticated
  using (user_id = (select auth.uid()));

-- audit log: append-only for users
grant select, insert on public.audit_logs to authenticated;
grant usage on sequence public.audit_logs_id_seq to authenticated;
create policy audit_logs_select_own on public.audit_logs for select to authenticated
  using (user_id = (select auth.uid()));
create policy audit_logs_insert_own on public.audit_logs for insert to authenticated
  with check (user_id = (select auth.uid()));

grant select on public.application_status_transitions to authenticated;
create policy transitions_read on public.application_status_transitions for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- job_feed: one row per (user, logical job) with the latest application state.
-- security_invoker makes the view obey the caller's RLS.
-- ---------------------------------------------------------------------------
create view public.job_feed with (security_invoker = true) as
select
  m.user_id,
  m.id as match_id,
  j.id as job_id,
  j.source, j.external_id, j.source_url, j.canonical_url, j.dedupe_key,
  j.title, j.company, j.company_website, j.location_text, j.country, j.region, j.city,
  j.work_mode, j.remote_scope, j.employment_type, j.experience_level,
  j.salary_min, j.salary_max, j.salary_currency, j.salary_period,
  j.description_text, j.required_skills, j.preferred_skills,
  j.application_method, j.application_url, j.ats_provider, j.form_support,
  j.contact_email, j.contact_email_status, j.contact_email_evidence,
  j.posted_at, j.discovered_at, j.last_verified_at, j.status as job_status, j.search_tsv,
  m.score, m.deterministic_score, m.llm_score, m.factors, m.matching, m.missing, m.concerns,
  m.explanation, m.recommended_action, m.feedback, m.saved, m.excluded, m.applied_elsewhere,
  m.first_seen_at, m.scored_at,
  a.id as application_id,
  a.status as application_status,
  a.method as application_method_used,
  a.submitted_at as application_submitted_at,
  (a.status is not null and a.status in (
    'queued', 'sending', 'submitting', 'email_sent', 'submitted', 'submission_unconfirmed',
    'withdrawn', 'rejected', 'interview', 'offer', 'hired'
  )) as is_applied_or_in_flight
from public.job_matches m
join public.jobs j on j.id = m.job_id
left join lateral (
  select ar.id, ar.status, ar.method, ar.submitted_at
  from public.application_records ar
  where ar.user_id = m.user_id and ar.application_key = j.dedupe_key
  order by ar.attempt_number desc
  limit 1
) a on true
where j.duplicate_of is null;

grant select on public.job_feed to authenticated, service_role;
