-- Job Agent: core schema.
-- Conventions: text + check constraints instead of enums (cheaper to evolve),
-- every user-owned table carries user_id and is protected by RLS in 0002.

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- users (mirror of auth.users so the rest of the schema has a stable FK target)
-- ---------------------------------------------------------------------------
create table public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger users_updated_at before update on public.users
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- resumes
-- ---------------------------------------------------------------------------
create table public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  storage_path text not null,
  original_filename text not null,
  mime_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  sha256 text not null,
  label text,
  is_default boolean not null default false,
  extracted_text text,
  extraction_method text check (extraction_method in ('text', 'llm_document')),
  structured_profile jsonb,
  extraction_status text not null default 'uploaded'
    check (extraction_status in ('uploaded', 'extracted', 'needs_ocr', 'analyzing', 'analyzed', 'failed')),
  extraction_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, sha256)
);
create unique index resumes_one_default_per_user on public.resumes (user_id) where is_default;
create trigger resumes_updated_at before update on public.resumes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- candidate_profiles
-- `profile` holds the provenance-tagged structure validated by lib/resume/schema.ts.
-- ---------------------------------------------------------------------------
create table public.candidate_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users (id) on delete cascade,
  source_resume_id uuid references public.resumes (id) on delete set null,
  profile jsonb not null default '{}'::jsonb,
  search_profile jsonb not null default '{}'::jsonb,
  full_name text,
  contact_email text,
  headline text,
  profile_version integer not null default 1,
  completeness integer not null default 0 check (completeness between 0 and 100),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger candidate_profiles_updated_at before update on public.candidate_profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- job_preferences (one row per user; also carries automation controls)
-- A NULL daily limit means "unlimited" (still subject to provider caps).
-- ---------------------------------------------------------------------------
create table public.job_preferences (
  user_id uuid primary key references public.users (id) on delete cascade,
  target_countries text[] not null default '{}',
  target_cities jsonb not null default '[]'::jsonb,
  preferred_roles text[] not null default '{}',
  excluded_roles text[] not null default '{}',
  keywords text[] not null default '{}',
  excluded_keywords text[] not null default '{}',
  seniority text[] not null default '{}',
  work_modes text[] not null default '{}',
  employment_types text[] not null default '{}',
  remote_only boolean not null default false,
  remote_worldwide boolean not null default false,
  open_to_relocation boolean not null default false,
  work_authorization jsonb not null default '{}'::jsonb,
  salary_min numeric,
  salary_currency text,
  date_filter jsonb not null default '{"preset":"30d","includeUnknown":true}'::jsonb,
  min_match_score integer not null default 0 check (min_match_score between 0 and 100),
  match_weights jsonb not null default '{}'::jsonb,
  learned_signals jsonb not null default '{}'::jsonb,
  timezone text not null default 'UTC',
  daily_email_limit integer check (daily_email_limit is null or daily_email_limit >= 0),
  daily_form_limit integer check (daily_form_limit is null or daily_form_limit >= 0),
  daily_combined_limit integer check (daily_combined_limit is null or daily_combined_limit >= 0),
  sending_hours_start smallint check (sending_hours_start between 0 and 23),
  sending_hours_end smallint check (sending_hours_end between 0 and 23),
  min_action_delay_seconds integer not null default 45 check (min_action_delay_seconds >= 5),
  max_browser_sessions integer not null default 1 check (max_browser_sessions between 1 and 4),
  max_retry_attempts integer not null default 3 check (max_retry_attempts between 1 and 10),
  strict_captcha_mode boolean not null default false,
  automation_paused boolean not null default false,
  emergency_stop boolean not null default false,
  discovery_frequency text not null default 'manual'
    check (discovery_frequency in ('manual', 'hourly', 'every_6h', 'daily')),
  llm_provider text,
  llm_model text,
  llm_match_top_n integer not null default 15 check (llm_match_top_n between 0 and 100),
  default_resume_id uuid references public.resumes (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger job_preferences_updated_at before update on public.job_preferences
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- job_sources (per-user source configuration + health)
-- ---------------------------------------------------------------------------
create table public.job_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  provider text not null
    check (provider in ('greenhouse', 'lever', 'ashby', 'adzuna', 'jooble', 'remotive', 'arbeitnow', 'career_page')),
  config_key text not null default '',
  display_name text,
  config jsonb not null default '{}'::jsonb,
  sync_state jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  last_sync_at timestamptz,
  last_success_at timestamptz,
  last_status text check (last_status in ('ok', 'error', 'blocked', 'not_configured')),
  last_error text,
  consecutive_failures integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider, config_key)
);
create trigger job_sources_updated_at before update on public.job_sources
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- jobs (shared catalogue of public postings; no user data)
-- dedupe_key identifies the logical job across sources; duplicate_of links
-- secondary source records to the primary one instead of deleting them.
-- ---------------------------------------------------------------------------
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  external_id text not null,
  source_url text,
  canonical_url text,
  dedupe_key text not null,
  duplicate_of uuid references public.jobs (id) on delete set null,
  title text not null,
  company text not null,
  company_key text not null,
  company_website text,
  location_text text,
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  region text,
  city text,
  work_mode text check (work_mode in ('remote', 'hybrid', 'onsite')),
  remote_scope text,
  employment_type text,
  experience_level text,
  salary_min numeric,
  salary_max numeric,
  salary_currency text,
  salary_period text,
  description_text text,
  required_skills text[] not null default '{}',
  preferred_skills text[] not null default '{}',
  application_method text not null default 'unknown'
    check (application_method in ('email', 'form', 'external', 'unknown')),
  application_url text,
  ats_provider text,
  form_support text not null default 'unknown'
    check (form_support in ('supported', 'unsupported', 'unknown')),
  contact_email text,
  contact_email_status text check (contact_email_status in ('listed_in_posting', 'unverified')),
  contact_email_evidence text,
  contact_name text,
  posted_at timestamptz,
  discovered_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'closed', 'expired', 'unknown')),
  closed_reason text,
  source_metadata jsonb not null default '{}'::jsonb,
  search_tsv tsvector generated always as (
    to_tsvector('simple',
      coalesce(title, '') || ' ' || coalesce(company, '') || ' ' || coalesce(description_text, ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id)
);
create index jobs_dedupe_key_idx on public.jobs (dedupe_key);
create index jobs_canonical_url_idx on public.jobs (canonical_url) where canonical_url is not null;
create index jobs_application_url_idx on public.jobs (application_url) where application_url is not null;
create index jobs_company_key_idx on public.jobs (company_key);
create index jobs_posted_at_idx on public.jobs (posted_at desc nulls last);
create index jobs_country_city_idx on public.jobs (country, city);
create index jobs_duplicate_of_idx on public.jobs (duplicate_of) where duplicate_of is not null;
create index jobs_search_idx on public.jobs using gin (search_tsv);
create trigger jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- job_matches (per-user view of a job: score, evidence, and user flags)
-- ---------------------------------------------------------------------------
create table public.job_matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  job_id uuid not null references public.jobs (id) on delete cascade,
  source_id uuid references public.job_sources (id) on delete set null,
  score integer not null check (score between 0 and 100),
  deterministic_score integer not null check (deterministic_score between 0 and 100),
  llm_score integer check (llm_score is null or llm_score between 0 and 100),
  factors jsonb not null default '{}'::jsonb,
  matching jsonb not null default '[]'::jsonb,
  missing jsonb not null default '[]'::jsonb,
  concerns jsonb not null default '[]'::jsonb,
  explanation text,
  recommended_action text check (recommended_action in ('apply', 'review', 'skip')),
  feedback text check (feedback in ('relevant', 'not_relevant')),
  saved boolean not null default false,
  excluded boolean not null default false,
  applied_elsewhere boolean not null default false,
  profile_version integer not null default 1,
  first_seen_at timestamptz not null default now(),
  scored_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, job_id)
);
create index job_matches_user_score_idx on public.job_matches (user_id, score desc);
create index job_matches_user_saved_idx on public.job_matches (user_id) where saved;
create index job_matches_job_idx on public.job_matches (job_id);

-- ---------------------------------------------------------------------------
-- application_records
-- application_key = jobs.dedupe_key at creation time. One row per genuine
-- attempt; (user_id, application_key, attempt_number) is the dedupe constraint.
-- ---------------------------------------------------------------------------
create table public.application_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  job_id uuid not null references public.jobs (id) on delete restrict,
  method text not null check (method in ('email', 'form')),
  status text not null default 'needs_review' check (status in (
    'discovered', 'saved', 'needs_review', 'ready_to_apply', 'queued', 'sending', 'submitting',
    'email_sent', 'submitted', 'submission_unconfirmed', 'failed', 'needs_attention',
    'withdrawn', 'rejected', 'interview', 'offer', 'hired')),
  application_key text not null,
  attempt_number integer not null default 1 check (attempt_number >= 1),
  resume_id uuid references public.resumes (id) on delete set null,
  cover_letter text,
  unverified_recipient_ack boolean not null default false,
  attention_reason text,
  approved_at timestamptz,
  submitted_at timestamptz,
  confirmation_status text not null default 'none'
    check (confirmation_status in ('none', 'provider_confirmed', 'page_confirmed', 'user_confirmed', 'unconfirmed')),
  confirmation_evidence jsonb not null default '{}'::jsonb,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, application_key, attempt_number)
);
create index application_records_user_status_idx on public.application_records (user_id, status);
create index application_records_user_submitted_idx on public.application_records (user_id, submitted_at desc);
create index application_records_job_idx on public.application_records (job_id);
create trigger application_records_updated_at before update on public.application_records
  for each row execute function public.set_updated_at();

create table public.application_events (
  id bigint generated always as identity primary key,
  application_id uuid not null references public.application_records (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  from_status text,
  to_status text not null,
  note text,
  created_at timestamptz not null default now()
);
create index application_events_app_idx on public.application_events (application_id, created_at);

-- ---------------------------------------------------------------------------
-- application_emails (one per application attempt)
-- idempotency_key doubles as the RFC 822 Message-ID local part used to
-- reconcile uncertain sends against the Gmail Sent label.
-- ---------------------------------------------------------------------------
create table public.application_emails (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null unique references public.application_records (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  recipient text not null default '',
  subject text not null default '',
  body text not null default '',
  attachment_resume_id uuid references public.resumes (id) on delete set null,
  idempotency_key uuid not null unique default gen_random_uuid(),
  rfc822_message_id text,
  gmail_message_id text,
  gmail_thread_id text,
  send_status text not null default 'draft'
    check (send_status in ('draft', 'queued', 'sending', 'sent', 'failed', 'uncertain', 'skipped')),
  attempt_count integer not null default 0,
  last_attempt_at timestamptz,
  last_error text,
  sent_at timestamptz,
  generated_model text,
  edited_by_user boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sent_requires_provider_id check (send_status <> 'sent' or gmail_message_id is not null)
);
create index application_emails_user_idx on public.application_emails (user_id, created_at desc);
create trigger application_emails_updated_at before update on public.application_emails
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- application_form_runs
-- phase lets the worker tell "crashed while filling" (safe to retry) apart
-- from "crashed after submit was clicked" (must not be retried blindly).
-- ---------------------------------------------------------------------------
create table public.application_form_runs (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.application_records (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  provider text,
  mode text not null default 'submit' check (mode in ('preflight', 'submit')),
  run_status text not null default 'running' check (run_status in (
    'running', 'preflight_ready', 'preflight_blocked', 'submitted', 'unconfirmed',
    'needs_attention', 'failed')),
  phase text not null default 'started'
    check (phase in ('started', 'filling', 'submit_clicked', 'verifying', 'done')),
  field_mapping jsonb not null default '[]'::jsonb,
  missing_fields jsonb not null default '[]'::jsonb,
  validation_errors jsonb not null default '[]'::jsonb,
  blockers jsonb not null default '[]'::jsonb,
  submission_reference text,
  confirmation_evidence jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);
create index application_form_runs_app_idx on public.application_form_runs (application_id, started_at desc);

-- ---------------------------------------------------------------------------
-- approved_answers (answer bank; only user-entered values live here)
-- ---------------------------------------------------------------------------
create table public.approved_answers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  question_key text not null,
  question_text text,
  answer text not null,
  sensitive boolean not null default false,
  verification_status text not null default 'user_approved'
    check (verification_status in ('user_approved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, question_key)
);
create trigger approved_answers_updated_at before update on public.approved_answers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- automation batches + queue items
-- ---------------------------------------------------------------------------
create table public.automation_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  -- form_preflight batches only read a form (never submit), so they need no approval
  batch_type text not null check (batch_type in ('email', 'form', 'form_preflight')),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'running', 'completed', 'cancelled')),
  approved_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint running_requires_approval check (
    batch_type = 'form_preflight' or status not in ('approved', 'running') or approved_at is not null
  )
);
create index automation_batches_user_idx on public.automation_batches (user_id, created_at desc);
create trigger automation_batches_updated_at before update on public.automation_batches
  for each row execute function public.set_updated_at();

create table public.automation_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.automation_batches (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  application_id uuid not null references public.application_records (id) on delete cascade,
  status text not null default 'pending' check (status in (
    'pending', 'processing', 'succeeded', 'failed', 'skipped', 'needs_attention', 'cancelled')),
  attempt_count integer not null default 0,
  next_attempt_at timestamptz,
  locked_at timestamptz,
  locked_by text,
  last_error text,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, application_id)
);
create index automation_batch_items_claim_idx on public.automation_batch_items (status, next_attempt_at)
  where status in ('pending', 'processing');
create index automation_batch_items_user_idx on public.automation_batch_items (user_id, status);
create trigger automation_batch_items_updated_at before update on public.automation_batch_items
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- integrations. Token ciphertext lives in a table with RLS and no policies,
-- so only the service role (server/worker) can ever read it.
-- ---------------------------------------------------------------------------
create table public.integration_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  provider text not null check (provider in ('gmail')),
  account_identity text,
  scopes text[] not null default '{}',
  status text not null default 'connected'
    check (status in ('connected', 'reauth_required', 'revoked', 'error')),
  access_token_expires_at timestamptz,
  last_error text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);
create trigger integration_connections_updated_at before update on public.integration_connections
  for each row execute function public.set_updated_at();

create table public.integration_secrets (
  connection_id uuid primary key references public.integration_connections (id) on delete cascade,
  ciphertext text not null,
  key_version integer not null default 1,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- discovery runs (also the scheduling lock: one queued/running run per user)
-- ---------------------------------------------------------------------------
create table public.discovery_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  trigger text not null check (trigger in ('manual', 'scheduled')),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  stage text,
  source_results jsonb not null default '[]'::jsonb,
  jobs_seen integer not null default 0,
  jobs_new integer not null default 0,
  jobs_matched integer not null default 0,
  error text,
  locked_at timestamptz,
  locked_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);
create unique index discovery_runs_one_active_per_user on public.discovery_runs (user_id)
  where status in ('queued', 'running');
create index discovery_runs_user_idx on public.discovery_runs (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- audit log + rate limiting
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  user_id uuid references public.users (id) on delete cascade,
  action text not null,
  resource_type text,
  resource_id text,
  outcome text not null default 'success' check (outcome in ('success', 'failure', 'denied')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_user_idx on public.audit_logs (user_id, created_at desc);

create table public.rate_limits (
  user_id uuid not null references public.users (id) on delete cascade,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (user_id, bucket, window_start)
);

-- ---------------------------------------------------------------------------
-- allowed application status transitions (reference data, mirrored by
-- lib/applications/state.ts; tests assert the two stay identical)
-- ---------------------------------------------------------------------------
create table public.application_status_transitions (
  from_status text not null,
  to_status text not null,
  primary key (from_status, to_status)
);

insert into public.application_status_transitions (from_status, to_status) values
  ('discovered', 'saved'), ('discovered', 'needs_review'), ('saved', 'needs_review'),
  ('needs_review', 'ready_to_apply'), ('needs_review', 'needs_attention'), ('needs_review', 'withdrawn'),
  ('ready_to_apply', 'needs_review'), ('ready_to_apply', 'queued'), ('ready_to_apply', 'withdrawn'),
  ('queued', 'sending'), ('queued', 'submitting'), ('queued', 'ready_to_apply'),
  ('queued', 'needs_attention'), ('queued', 'failed'),
  ('sending', 'email_sent'), ('sending', 'failed'), ('sending', 'needs_attention'),
  ('sending', 'submission_unconfirmed'), ('sending', 'queued'),
  ('submitting', 'submitted'), ('submitting', 'failed'), ('submitting', 'needs_attention'),
  ('submitting', 'submission_unconfirmed'), ('submitting', 'queued'),
  ('failed', 'queued'), ('failed', 'needs_review'), ('failed', 'ready_to_apply'), ('failed', 'withdrawn'),
  ('needs_attention', 'needs_review'), ('needs_attention', 'ready_to_apply'), ('needs_attention', 'queued'),
  ('needs_attention', 'failed'), ('needs_attention', 'withdrawn'),
  ('needs_attention', 'email_sent'), ('needs_attention', 'submitted'),
  ('submission_unconfirmed', 'email_sent'), ('submission_unconfirmed', 'submitted'),
  ('submission_unconfirmed', 'failed'), ('submission_unconfirmed', 'needs_attention'),
  ('email_sent', 'interview'), ('email_sent', 'rejected'), ('email_sent', 'offer'), ('email_sent', 'withdrawn'),
  ('submitted', 'interview'), ('submitted', 'rejected'), ('submitted', 'offer'), ('submitted', 'withdrawn'),
  ('interview', 'offer'), ('interview', 'rejected'), ('interview', 'withdrawn'), ('interview', 'hired'),
  ('offer', 'hired'), ('offer', 'rejected'), ('offer', 'withdrawn');

create or replace function public.enforce_application_transition()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into public.application_events (application_id, user_id, from_status, to_status)
    values (new.id, new.user_id, null, new.status);
    return new;
  end if;

  if new.status is distinct from old.status then
    if not exists (
      select 1 from public.application_status_transitions t
      where t.from_status = old.status and t.to_status = new.status
    ) then
      raise exception 'INVALID_STATUS_TRANSITION: % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;

    -- "Sent"/"submitted" must always carry evidence of how it was confirmed.
    if new.status in ('email_sent', 'submitted') and new.confirmation_status in ('none', 'unconfirmed') then
      raise exception 'CONFIRMATION_REQUIRED: status % needs confirmation evidence', new.status
        using errcode = 'check_violation';
    end if;

    insert into public.application_events (application_id, user_id, from_status, to_status, note)
    values (new.id, new.user_id, old.status, new.status, new.attention_reason);
  end if;
  return new;
end $$;

create trigger application_records_transition_ins after insert on public.application_records
  for each row execute function public.enforce_application_transition();
create trigger application_records_transition_upd before update on public.application_records
  for each row execute function public.enforce_application_transition();

-- ---------------------------------------------------------------------------
-- new auth user -> public.users + default preferences
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email) values (new.id, coalesce(new.email, ''))
  on conflict (id) do nothing;
  insert into public.job_preferences (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
