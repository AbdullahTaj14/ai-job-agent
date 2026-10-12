-- Functions that own the invariants: deduplication, approval, the work queue,
-- server-side daily limits, and outcome recording.
--
-- Two audiences:
--   * user RPCs  -> SECURITY DEFINER, always scoped by auth.uid(), granted to `authenticated`
--   * worker RPCs -> granted to `service_role` only

-- ---------------------------------------------------------------------------
-- time helpers (tolerate an invalid timezone instead of failing the queue)
-- ---------------------------------------------------------------------------
create or replace function public.user_day_start(p_tz text)
returns timestamptz language plpgsql stable as $$
begin
  return date_trunc('day', now() at time zone p_tz) at time zone p_tz;
exception when others then
  return date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
end $$;

create or replace function public.user_local_hour(p_tz text)
returns integer language plpgsql stable as $$
begin
  return extract(hour from now() at time zone p_tz)::integer;
exception when others then
  return extract(hour from now() at time zone 'UTC')::integer;
end $$;

create or replace function public.within_sending_hours(p_tz text, p_start smallint, p_end smallint)
returns boolean language plpgsql stable as $$
declare
  h integer;
begin
  if p_start is null or p_end is null or p_start = p_end then
    return true;
  end if;
  h := public.user_local_hour(p_tz);
  if p_start < p_end then
    return h >= p_start and h < p_end;
  end if;
  return h >= p_start or h < p_end;  -- window wraps midnight
end $$;

-- ---------------------------------------------------------------------------
-- audit helper
-- ---------------------------------------------------------------------------
create or replace function public.write_audit(
  p_user uuid, p_action text, p_resource_type text, p_resource_id text,
  p_outcome text default 'success', p_metadata jsonb default '{}'::jsonb
) returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs (user_id, action, resource_type, resource_id, outcome, metadata)
  values (p_user, p_action, p_resource_type, p_resource_id, p_outcome, coalesce(p_metadata, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- rate limiting (fixed window, shared across server instances)
-- ---------------------------------------------------------------------------
create or replace function public.check_rate_limit(p_bucket text, p_max integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_window timestamptz;
  v_hits integer;
begin
  if v_user is null then
    return false;
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits (user_id, bucket, window_start, hits)
  values (v_user, p_bucket, v_window, 1)
  on conflict (user_id, bucket, window_start) do update set hits = public.rate_limits.hits + 1
  returning hits into v_hits;
  return v_hits <= p_max;
end $$;

-- ---------------------------------------------------------------------------
-- daily usage. "Used" = confirmed today + in flight + unconfirmed today,
-- so an uncertain send can never be used to exceed a limit.
-- ---------------------------------------------------------------------------
create or replace function public.compute_daily_usage(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  prefs public.job_preferences;
  v_start timestamptz;
  v_email_confirmed integer;
  v_form_confirmed integer;
  v_email_flight integer;
  v_form_flight integer;
  v_unconfirmed_email integer;
  v_unconfirmed_form integer;
  v_failed integer;
begin
  select * into prefs from public.job_preferences where user_id = p_user;
  v_start := public.user_day_start(coalesce(prefs.timezone, 'UTC'));

  select
    count(*) filter (where method = 'email' and status in ('email_sent', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')
                     and submitted_at >= v_start),
    count(*) filter (where method = 'form' and status in ('submitted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')
                     and submitted_at >= v_start),
    count(*) filter (where method = 'email' and status = 'sending'),
    count(*) filter (where method = 'form' and status = 'submitting'),
    count(*) filter (where method = 'email' and status = 'submission_unconfirmed' and updated_at >= v_start),
    count(*) filter (where method = 'form' and status = 'submission_unconfirmed' and updated_at >= v_start),
    count(*) filter (where status = 'failed' and updated_at >= v_start)
  into v_email_confirmed, v_form_confirmed, v_email_flight, v_form_flight,
       v_unconfirmed_email, v_unconfirmed_form, v_failed
  from public.application_records
  where user_id = p_user;

  return jsonb_build_object(
    'day_start', v_start,
    'timezone', coalesce(prefs.timezone, 'UTC'),
    'email_confirmed', v_email_confirmed,
    'form_confirmed', v_form_confirmed,
    'email_in_flight', v_email_flight,
    'form_in_flight', v_form_flight,
    'email_unconfirmed', v_unconfirmed_email,
    'form_unconfirmed', v_unconfirmed_form,
    'failed_today', v_failed,
    'email_used', v_email_confirmed + v_email_flight + v_unconfirmed_email,
    'form_used', v_form_confirmed + v_form_flight + v_unconfirmed_form,
    'daily_email_limit', prefs.daily_email_limit,
    'daily_form_limit', prefs.daily_form_limit,
    'daily_combined_limit', prefs.daily_combined_limit,
    'automation_paused', coalesce(prefs.automation_paused, false),
    'emergency_stop', coalesce(prefs.emergency_stop, false)
  );
end $$;

create or replace function public.daily_usage()
returns jsonb language sql stable security definer set search_path = public as $$
  select public.compute_daily_usage(auth.uid());
$$;

-- ---------------------------------------------------------------------------
-- create_application: the single entry point for starting an application.
-- Serialised per (user, logical job) so concurrent calls cannot double-create.
-- ---------------------------------------------------------------------------
create or replace function public.create_application(
  p_job_id uuid, p_method text, p_allow_reapply boolean default false
) returns public.application_records
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_job public.jobs;
  v_latest public.application_records;
  v_new public.application_records;
  v_resume uuid;
  v_attempt integer := 1;
begin
  if v_user is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if p_method not in ('email', 'form') then
    raise exception 'INVALID_METHOD';
  end if;

  select j.* into v_job
  from public.jobs j
  join public.job_matches m on m.job_id = j.id and m.user_id = v_user
  where j.id = p_job_id;
  if not found then
    raise exception 'JOB_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user::text || '|' || v_job.dedupe_key, 0));

  select * into v_latest
  from public.application_records
  where user_id = v_user and application_key = v_job.dedupe_key
  order by attempt_number desc
  limit 1;

  if found then
    if v_latest.status in ('needs_review', 'ready_to_apply', 'failed', 'needs_attention') then
      return v_latest;  -- idempotent: reuse the open attempt
    elsif v_latest.status in ('queued', 'sending', 'submitting', 'submission_unconfirmed') then
      raise exception 'PRIOR_ATTEMPT_UNRESOLVED' using detail = v_latest.id::text;
    elsif not p_allow_reapply then
      raise exception 'ALREADY_APPLIED' using detail = v_latest.id::text;
    end if;
    v_attempt := v_latest.attempt_number + 1;
  end if;

  select coalesce(
    (select p.default_resume_id from public.job_preferences p where p.user_id = v_user),
    (select r.id from public.resumes r where r.user_id = v_user and r.is_default limit 1),
    (select r.id from public.resumes r where r.user_id = v_user order by r.created_at desc limit 1)
  ) into v_resume;

  insert into public.application_records (user_id, job_id, method, status, application_key, attempt_number, resume_id)
  values (v_user, v_job.id, p_method, 'needs_review', v_job.dedupe_key, v_attempt, v_resume)
  returning * into v_new;

  if p_method = 'email' then
    insert into public.application_emails (application_id, user_id, recipient, attachment_resume_id)
    values (v_new.id, v_user, coalesce(v_job.contact_email, ''), v_resume);
  end if;

  perform public.write_audit(v_user, 'application.created', 'application', v_new.id::text, 'success',
    jsonb_build_object('method', p_method, 'attempt', v_attempt, 'reapply', v_attempt > 1));
  return v_new;
end $$;

-- ---------------------------------------------------------------------------
-- readiness: needs_review -> ready_to_apply only when the application is
-- actually sendable. An unverified recipient needs an explicit acknowledgement.
-- ---------------------------------------------------------------------------
create or replace function public.mark_application_ready(
  p_application_id uuid, p_ack_unverified boolean default false
) returns public.application_records
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_app public.application_records;
  v_job public.jobs;
  v_email public.application_emails;
  v_verified boolean;
begin
  select * into v_app from public.application_records
  where id = p_application_id and user_id = v_user
  for update;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_app.status = 'ready_to_apply' then
    return v_app;
  end if;
  if v_app.status not in ('needs_review', 'failed', 'needs_attention') then
    raise exception 'NOT_READY: application is %', v_app.status;
  end if;
  if v_app.resume_id is null or not exists (
    select 1 from public.resumes r where r.id = v_app.resume_id and r.user_id = v_user
  ) then
    raise exception 'NOT_READY: no resume selected';
  end if;

  select * into v_job from public.jobs where id = v_app.job_id;
  if v_job.status in ('closed', 'expired') then
    raise exception 'NOT_READY: the job listing is %', v_job.status;
  end if;

  if v_app.method = 'email' then
    select * into v_email from public.application_emails where application_id = v_app.id for update;
    if not found then
      raise exception 'NOT_READY: no email draft';
    end if;
    if v_email.send_status in ('sent', 'sending', 'uncertain', 'queued') then
      raise exception 'NOT_READY: email is %', v_email.send_status;
    end if;
    if v_email.recipient !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception 'NOT_READY: recipient is not a valid email address';
    end if;
    if btrim(v_email.subject) = '' or btrim(v_email.body) = '' then
      raise exception 'NOT_READY: subject and body are required';
    end if;
    if v_email.attachment_resume_id is null then
      raise exception 'NOT_READY: no resume attached';
    end if;
    v_verified := v_job.contact_email_status = 'listed_in_posting'
      and lower(v_email.recipient) = lower(coalesce(v_job.contact_email, ''));
    if not v_verified and not p_ack_unverified then
      raise exception 'NOT_READY: recipient is unverified and was not acknowledged';
    end if;
    update public.application_emails
    set send_status = 'draft', last_error = null
    where id = v_email.id;
  else
    if v_job.application_url is null then
      raise exception 'NOT_READY: no application form URL';
    end if;
  end if;

  update public.application_records
  set status = 'ready_to_apply',
      attention_reason = null,
      unverified_recipient_ack = (v_app.method = 'email' and not coalesce(v_verified, true))
  where id = v_app.id
  returning * into v_app;
  return v_app;
end $$;

create or replace function public.return_application_to_review(p_application_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.application_records
  set status = 'needs_review'
  where id = p_application_id and user_id = auth.uid()
    and status in ('ready_to_apply', 'failed', 'needs_attention');
end $$;

-- ---------------------------------------------------------------------------
-- manual status changes a person is allowed to make
-- ---------------------------------------------------------------------------
create or replace function public.set_application_status(
  p_application_id uuid, p_status text, p_note text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
begin
  if p_status not in ('withdrawn', 'rejected', 'interview', 'offer', 'hired') then
    raise exception 'STATUS_NOT_MANUALLY_SETTABLE: %', p_status;
  end if;
  update public.application_records set status = p_status
  where id = p_application_id and user_id = v_user;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_note is not null and btrim(p_note) <> '' then
    update public.application_events set note = left(p_note, 2000)
    where id = (select max(id) from public.application_events where application_id = p_application_id);
  end if;
  perform public.write_audit(v_user, 'application.status_set', 'application', p_application_id::text,
    'success', jsonb_build_object('status', p_status));
end $$;

-- A person resolves an ambiguous result. Nothing is retried until they do.
create or replace function public.resolve_unconfirmed(p_application_id uuid, p_resolution text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_app public.application_records;
begin
  if p_resolution not in ('confirmed', 'not_submitted') then
    raise exception 'INVALID_RESOLUTION';
  end if;
  select * into v_app from public.application_records
  where id = p_application_id and user_id = v_user
  for update;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_app.status not in ('submission_unconfirmed', 'needs_attention') then
    raise exception 'NOT_RESOLVABLE: application is %', v_app.status;
  end if;

  if p_resolution = 'confirmed' then
    update public.application_records
    set status = case when method = 'email' then 'email_sent' else 'submitted' end,
        confirmation_status = 'user_confirmed',
        confirmation_evidence = confirmation_evidence
          || jsonb_build_object('resolved_by', 'user', 'resolved_at', now()),
        submitted_at = coalesce(submitted_at, now()),
        attention_reason = null
    where id = v_app.id;
    update public.automation_batch_items set status = 'succeeded', locked_at = null, locked_by = null
    where application_id = v_app.id and status in ('pending', 'needs_attention');
  else
    update public.application_records
    set status = 'failed', confirmation_status = 'none',
        attention_reason = 'Marked as not submitted by you'
    where id = v_app.id;
    update public.application_emails set send_status = 'failed'
    where application_id = v_app.id and send_status in ('uncertain', 'sending', 'queued');
    update public.automation_batch_items set status = 'failed', locked_at = null, locked_by = null
    where application_id = v_app.id and status in ('pending', 'needs_attention');
  end if;

  perform public.write_audit(v_user, 'application.unconfirmed_resolved', 'application', v_app.id::text,
    'success', jsonb_build_object('resolution', p_resolution));
end $$;

-- ---------------------------------------------------------------------------
-- batches
-- ---------------------------------------------------------------------------
create or replace function public.refresh_batch_status(p_batch_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.automation_batches b
  set status = 'completed', completed_at = now()
  where b.id = p_batch_id and b.status = 'running'
    and not exists (
      select 1 from public.automation_batch_items i
      where i.batch_id = b.id and i.status in ('pending', 'processing')
    );
end $$;

-- Every requested application becomes an item. Ones that are not ready are
-- kept as `skipped` with a reason so nothing silently drops out of a batch.
create or replace function public.create_batch(p_type text, p_application_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_batch uuid;
  v_app public.application_records;
  v_id uuid;
  v_method text;
  v_reason text;
begin
  if v_user is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if p_type not in ('email', 'form', 'form_preflight') then
    raise exception 'INVALID_BATCH_TYPE';
  end if;
  if p_application_ids is null or cardinality(p_application_ids) = 0 then
    raise exception 'EMPTY_BATCH';
  end if;
  v_method := case when p_type = 'email' then 'email' else 'form' end;

  insert into public.automation_batches (user_id, batch_type, status, started_at)
  values (v_user, p_type,
          case when p_type = 'form_preflight' then 'running' else 'draft' end,
          case when p_type = 'form_preflight' then now() else null end)
  returning id into v_batch;

  foreach v_id in array (select array_agg(distinct x) from unnest(p_application_ids) x) loop
    select * into v_app from public.application_records where id = v_id and user_id = v_user;
    if not found then
      raise exception 'UNKNOWN_APPLICATION: %', v_id;
    end if;

    v_reason := null;
    if v_app.method <> v_method then
      v_reason := 'This is a ' || v_app.method || ' application';
    elsif exists (
      select 1 from public.automation_batch_items i
      join public.automation_batches b on b.id = i.batch_id
      where i.application_id = v_app.id and i.status in ('pending', 'processing')
        and b.status in ('draft', 'approved', 'running')
    ) then
      v_reason := 'Already in another active batch';
    elsif p_type = 'form_preflight' then
      if v_app.status not in ('needs_review', 'ready_to_apply', 'failed', 'needs_attention') then
        v_reason := 'Cannot check a form while the application is ' || v_app.status;
      end if;
    elsif v_app.status <> 'ready_to_apply' then
      v_reason := 'Not ready: application is ' || v_app.status;
    end if;

    insert into public.automation_batch_items (batch_id, user_id, application_id, status, last_error)
    values (v_batch, v_user, v_app.id,
            case when v_reason is null then 'pending' else 'skipped' end, v_reason);
  end loop;

  perform public.write_audit(v_user, 'batch.created', 'batch', v_batch::text, 'success',
    jsonb_build_object('type', p_type, 'requested', cardinality(p_application_ids)));
  if p_type = 'form_preflight' then
    perform public.refresh_batch_status(v_batch);
  end if;
  return v_batch;
end $$;

create or replace function public.approve_batch(p_batch_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
begin
  update public.automation_batches
  set status = 'approved', approved_at = now()
  where id = p_batch_id and user_id = v_user and status = 'draft'
    and batch_type in ('email', 'form');
  if not found then
    raise exception 'BATCH_NOT_APPROVABLE';
  end if;
  update public.application_records a set approved_at = now()
  from public.automation_batch_items i
  where i.batch_id = p_batch_id and i.application_id = a.id and i.status = 'pending';
  perform public.write_audit(v_user, 'batch.approved', 'batch', p_batch_id::text);
end $$;

-- The one explicit action that lets the worker begin. Requires prior approval.
create or replace function public.start_batch(p_batch_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_batch public.automation_batches;
  v_item record;
begin
  select * into v_batch from public.automation_batches
  where id = p_batch_id and user_id = v_user
  for update;
  if not found or v_batch.status <> 'approved' or v_batch.approved_at is null then
    raise exception 'BATCH_NOT_APPROVED';
  end if;

  for v_item in
    select i.id, i.application_id, a.status as app_status
    from public.automation_batch_items i
    join public.application_records a on a.id = i.application_id
    where i.batch_id = p_batch_id and i.status = 'pending'
  loop
    if v_item.app_status <> 'ready_to_apply' then
      update public.automation_batch_items
      set status = 'skipped', last_error = 'No longer ready: application is ' || v_item.app_status
      where id = v_item.id;
    else
      update public.application_records set status = 'queued' where id = v_item.application_id;
      update public.application_emails set send_status = 'queued'
      where application_id = v_item.application_id and send_status = 'draft';
    end if;
  end loop;

  update public.automation_batches set status = 'running', started_at = now() where id = p_batch_id;
  perform public.refresh_batch_status(p_batch_id);
  perform public.write_audit(v_user, 'batch.started', 'batch', p_batch_id::text);
end $$;

-- Stops everything that has not started. Items already in flight are left to
-- finish and record their real outcome.
create or replace function public.cancel_batch(p_batch_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
begin
  perform 1 from public.automation_batches
  where id = p_batch_id and user_id = v_user and status in ('draft', 'approved', 'running')
  for update;
  if not found then
    raise exception 'BATCH_NOT_CANCELLABLE';
  end if;

  update public.application_records a set status = 'ready_to_apply'
  from public.automation_batch_items i
  where i.batch_id = p_batch_id and i.application_id = a.id
    and i.status = 'pending' and a.status = 'queued';
  update public.application_emails e set send_status = 'draft'
  from public.automation_batch_items i
  where i.batch_id = p_batch_id and i.application_id = e.application_id
    and i.status = 'pending' and e.send_status = 'queued';
  update public.automation_batch_items set status = 'cancelled'
  where batch_id = p_batch_id and status = 'pending';

  update public.automation_batches
  set status = case
        when exists (select 1 from public.automation_batch_items where batch_id = p_batch_id and status = 'processing')
        then 'running' else 'cancelled' end,
      completed_at = now()
  where id = p_batch_id;
  perform public.refresh_batch_status(p_batch_id);
  perform public.write_audit(v_user, 'batch.cancelled', 'batch', p_batch_id::text);
end $$;

create or replace function public.exclude_batch_item(p_item_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_item public.automation_batch_items;
begin
  select * into v_item from public.automation_batch_items
  where id = p_item_id and user_id = v_user and status = 'pending'
  for update;
  if not found then
    raise exception 'ITEM_NOT_EXCLUDABLE';
  end if;
  update public.application_records set status = 'ready_to_apply'
  where id = v_item.application_id and status = 'queued';
  update public.application_emails set send_status = 'draft'
  where application_id = v_item.application_id and send_status = 'queued';
  update public.automation_batch_items set status = 'cancelled', last_error = 'Excluded by you'
  where id = p_item_id;
  perform public.refresh_batch_status(v_item.batch_id);
end $$;

-- Retry is only offered for a definitive failure. Uncertain results go
-- through resolve_unconfirmed first.
create or replace function public.retry_batch_item(p_item_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_item public.automation_batch_items;
  v_app public.application_records;
  v_batch public.automation_batches;
begin
  select * into v_item from public.automation_batch_items
  where id = p_item_id and user_id = v_user and status = 'failed'
  for update;
  if not found then
    raise exception 'ITEM_NOT_RETRYABLE';
  end if;
  select * into v_batch from public.automation_batches where id = v_item.batch_id;
  if v_batch.approved_at is null and v_batch.batch_type <> 'form_preflight' then
    raise exception 'BATCH_NOT_APPROVED';
  end if;
  select * into v_app from public.application_records where id = v_item.application_id for update;
  if v_batch.batch_type <> 'form_preflight' then
    if v_app.status <> 'failed' then
      raise exception 'ITEM_NOT_RETRYABLE: application is %', v_app.status;
    end if;
    if exists (
      select 1 from public.application_emails e
      where e.application_id = v_app.id and (e.send_status in ('sent', 'uncertain', 'sending') or e.gmail_message_id is not null)
    ) then
      raise exception 'ITEM_NOT_RETRYABLE: the email may already have been sent';
    end if;
    update public.application_records set status = 'queued', attention_reason = null where id = v_app.id;
    update public.application_emails set send_status = 'queued', last_error = null
    where application_id = v_app.id and send_status = 'failed';
  end if;
  update public.automation_batch_items
  set status = 'pending', next_attempt_at = null, last_error = null, attempt_count = 0
  where id = p_item_id;
  update public.automation_batches set status = 'running', completed_at = null
  where id = v_item.batch_id and status in ('completed', 'cancelled');
  perform public.write_audit(v_user, 'batch.item_retried', 'batch_item', p_item_id::text);
end $$;

-- ---------------------------------------------------------------------------
-- discovery queue
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_discovery()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  select id into v_id from public.discovery_runs
  where user_id = v_user and status in ('queued', 'running')
  limit 1;
  if v_id is not null then
    return v_id;
  end if;
  begin
    insert into public.discovery_runs (user_id, trigger) values (v_user, 'manual') returning id into v_id;
  exception when unique_violation then
    select id into v_id from public.discovery_runs
    where user_id = v_user and status in ('queued', 'running')
    limit 1;
  end;
  return v_id;
end $$;

create or replace function public.claim_discovery_run(p_worker text)
returns setof public.discovery_runs
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  select id into v_id from public.discovery_runs
  where status = 'queued'
  order by created_at
  limit 1
  for update skip locked;
  if v_id is null then
    return;
  end if;
  return query
    update public.discovery_runs
    set status = 'running', started_at = now(), locked_at = now(), locked_by = p_worker, stage = 'starting'
    where id = v_id
    returning *;
end $$;

-- Called on every worker tick. The partial unique index is what guarantees a
-- single active run per user even if two workers call this at once.
create or replace function public.enqueue_due_discoveries()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer := 0;
  v_user record;
begin
  update public.discovery_runs
  set status = 'failed', error = 'Worker stopped before the run finished', completed_at = now()
  where status = 'running' and locked_at < now() - interval '45 minutes';

  delete from public.rate_limits where window_start < now() - interval '2 days';

  for v_user in
    select p.user_id, p.discovery_frequency
    from public.job_preferences p
    join public.candidate_profiles c on c.user_id = p.user_id and c.confirmed_at is not null
    where p.discovery_frequency <> 'manual'
      and not p.emergency_stop
      and not exists (
        select 1 from public.discovery_runs r
        where r.user_id = p.user_id and r.status in ('queued', 'running')
      )
      and coalesce(
        (select max(r.created_at) from public.discovery_runs r where r.user_id = p.user_id),
        'epoch'::timestamptz
      ) < now() - case p.discovery_frequency
            when 'hourly' then interval '1 hour'
            when 'every_6h' then interval '6 hours'
            else interval '24 hours' end
  loop
    begin
      insert into public.discovery_runs (user_id, trigger) values (v_user.user_id, 'scheduled');
      v_count := v_count + 1;
    exception when unique_violation then
      null;
    end;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- claim_batch_item: the only way work leaves the queue.
-- Enforces, on the server and under a per-user lock: emergency stop, pause,
-- sending hours, minimum delay, concurrency, and every daily limit.
-- A NULL user limit means "unlimited" but p_provider_daily_cap still applies.
-- ---------------------------------------------------------------------------
create or replace function public.claim_batch_item(
  p_worker text, p_type text, p_provider_daily_cap integer default null
) returns setof public.automation_batch_items
language plpgsql security definer set search_path = public as $$
declare
  cand record;
  prefs public.job_preferences;
  usage jsonb;
  v_method text := case when p_type = 'email' then 'email' else 'form' end;
  v_used integer;
  v_other integer;
  v_limit integer;
  v_processing integer;
  v_last timestamptz;
  v_result public.automation_batch_items;
begin
  for cand in
    select i.id, i.user_id, i.application_id
    from public.automation_batch_items i
    join public.automation_batches b on b.id = i.batch_id
    where b.batch_type = p_type and b.status = 'running' and i.status = 'pending'
      and (i.next_attempt_at is null or i.next_attempt_at <= now())
    order by i.next_attempt_at nulls first, i.created_at
    limit 25
    for update of i skip locked
  loop
    perform pg_advisory_xact_lock(hashtextextended('claim|' || cand.user_id::text, 0));
    select * into prefs from public.job_preferences where user_id = cand.user_id;

    if prefs.emergency_stop or prefs.automation_paused then
      continue;
    end if;

    select count(*), max(i.locked_at) into v_processing, v_last
    from public.automation_batch_items i
    join public.automation_batches b on b.id = i.batch_id
    where i.user_id = cand.user_id and b.batch_type = p_type
      and (i.status = 'processing' or i.locked_at > now() - make_interval(secs => prefs.min_action_delay_seconds));

    -- concurrency: one email at a time; forms up to max_browser_sessions
    if (select count(*) from public.automation_batch_items i
        join public.automation_batches b on b.id = i.batch_id
        where i.user_id = cand.user_id and i.status = 'processing'
          and b.batch_type in ('form', 'form_preflight')) >= prefs.max_browser_sessions
       and p_type <> 'email' then
      continue;
    end if;
    if p_type = 'email' and exists (
      select 1 from public.automation_batch_items i
      join public.automation_batches b on b.id = i.batch_id
      where i.user_id = cand.user_id and i.status = 'processing' and b.batch_type = 'email'
    ) then
      continue;
    end if;

    if p_type <> 'form_preflight' then
      if not public.within_sending_hours(prefs.timezone, prefs.sending_hours_start, prefs.sending_hours_end) then
        continue;
      end if;
      if v_last is not null and v_last > now() - make_interval(secs => prefs.min_action_delay_seconds) then
        continue;
      end if;

      usage := public.compute_daily_usage(cand.user_id);
      v_used := (usage ->> (v_method || '_used'))::integer;
      v_other := (usage ->> (case when v_method = 'email' then 'form_used' else 'email_used' end))::integer;

      v_limit := case when v_method = 'email' then prefs.daily_email_limit else prefs.daily_form_limit end;
      if p_provider_daily_cap is not null then
        v_limit := least(coalesce(v_limit, p_provider_daily_cap), p_provider_daily_cap);
      end if;
      if v_limit is not null and v_used >= v_limit then
        continue;
      end if;
      if prefs.daily_combined_limit is not null and v_used + v_other >= prefs.daily_combined_limit then
        continue;
      end if;
    end if;

    update public.automation_batch_items
    set status = 'processing', locked_at = now(), locked_by = p_worker, attempt_count = attempt_count + 1
    where id = cand.id
    returning * into v_result;

    if p_type <> 'form_preflight' then
      update public.application_records
      set status = case when p_type = 'email' then 'sending' else 'submitting' end
      where id = cand.application_id and status = 'queued';
      if not found then
        -- The application moved on (e.g. resolved manually); never act on it.
        update public.automation_batch_items
        set status = 'skipped', last_error = 'Application was no longer queued',
            locked_at = null, locked_by = null
        where id = cand.id;
        perform public.refresh_batch_status(v_result.batch_id);
        continue;
      end if;
    end if;

    return next v_result;
    return;
  end loop;
  return;
end $$;

-- ---------------------------------------------------------------------------
-- worker_record_outcome: one atomic write for the result of one item.
-- The transition trigger still validates the status change, so the worker
-- cannot mark something sent/submitted without confirmation evidence.
-- ---------------------------------------------------------------------------
create or replace function public.worker_record_outcome(
  p_item_id uuid,
  p_item_status text,
  p_application_status text default null,
  p_email_status text default null,
  p_error text default null,
  p_retry_at timestamptz default null,
  p_gmail_message_id text default null,
  p_gmail_thread_id text default null,
  p_confirmation_status text default null,
  p_confirmation_evidence jsonb default null,
  p_attention_reason text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_item public.automation_batch_items;
  v_app public.application_records;
begin
  select * into v_item from public.automation_batch_items where id = p_item_id for update;
  if not found then
    raise exception 'ITEM_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into v_app from public.application_records where id = v_item.application_id for update;

  if p_email_status is not null then
    update public.application_emails
    set send_status = p_email_status,
        gmail_message_id = coalesce(p_gmail_message_id, gmail_message_id),
        gmail_thread_id = coalesce(p_gmail_thread_id, gmail_thread_id),
        sent_at = case when p_email_status = 'sent' then coalesce(sent_at, now()) else sent_at end,
        last_error = case when p_email_status = 'sent' then null else left(p_error, 1000) end
    where application_id = v_app.id;
  end if;

  if p_application_status is not null and p_application_status <> v_app.status then
    update public.application_records
    set status = p_application_status,
        confirmation_status = coalesce(p_confirmation_status, confirmation_status),
        confirmation_evidence = confirmation_evidence || coalesce(p_confirmation_evidence, '{}'::jsonb),
        submitted_at = case when p_application_status in ('email_sent', 'submitted')
                            then coalesce(submitted_at, now()) else submitted_at end,
        attention_reason = case when p_application_status in ('email_sent', 'submitted') then null
                                else left(coalesce(p_attention_reason, p_error), 1000) end
    where id = v_app.id;
  elsif p_confirmation_evidence is not null then
    update public.application_records
    set confirmation_evidence = confirmation_evidence || p_confirmation_evidence
    where id = v_app.id;
  end if;

  update public.automation_batch_items
  set status = p_item_status,
      last_error = case when p_item_status = 'succeeded' then null else left(p_error, 1000) end,
      next_attempt_at = p_retry_at,
      -- locked_at is kept: it is the "last action" time the minimum-delay rule reads
      locked_by = null
  where id = p_item_id;

  perform public.refresh_batch_status(v_item.batch_id);
  perform public.write_audit(
    v_item.user_id,
    'automation.item_' || p_item_status,
    'application', v_app.id::text,
    case when p_item_status in ('failed', 'needs_attention') then 'failure' else 'success' end,
    jsonb_build_object(
      'application_status', coalesce(p_application_status, v_app.status),
      'email_status', p_email_status,
      'has_provider_id', p_gmail_message_id is not null
    )
  );
end $$;

-- ---------------------------------------------------------------------------
-- dashboard
-- ---------------------------------------------------------------------------
create or replace function public.dashboard_stats()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  prefs public.job_preferences;
  v_week timestamptz;
  v_jobs jsonb;
  v_apps jsonb;
begin
  if v_user is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  select * into prefs from public.job_preferences where user_id = v_user;
  begin
    v_week := date_trunc('week', now() at time zone coalesce(prefs.timezone, 'UTC'))
              at time zone coalesce(prefs.timezone, 'UTC');
  exception when others then
    v_week := date_trunc('week', now());
  end;

  select jsonb_build_object(
    'total_discovered', count(*),
    'new_matching', count(*) filter (
      where m.first_seen_at >= now() - interval '7 days'
        and m.score >= coalesce(prefs.min_match_score, 0)
        and not m.excluded and not m.applied_elsewhere
        and not exists (
          select 1 from public.application_records a
          where a.user_id = v_user and a.application_key = j.dedupe_key
        )),
    'saved', count(*) filter (
      where m.saved and not m.excluded
        and not exists (
          select 1 from public.application_records a
          where a.user_id = v_user and a.application_key = j.dedupe_key
            and a.status in ('email_sent', 'submitted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')
        ))
  ) into v_jobs
  from public.job_matches m
  join public.jobs j on j.id = m.job_id
  where m.user_id = v_user and j.duplicate_of is null;

  select jsonb_build_object(
    'ready_to_apply', count(*) filter (where status = 'ready_to_apply'),
    'in_progress', count(*) filter (where status in ('queued', 'sending', 'submitting')),
    'emails_sent', count(*) filter (where method = 'email' and submitted_at is not null
      and status in ('email_sent', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
    'forms_submitted', count(*) filter (where method = 'form' and submitted_at is not null
      and status in ('submitted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
    'awaiting_confirmation', count(*) filter (where status = 'submission_unconfirmed'),
    'failed', count(*) filter (where status = 'failed'),
    'needs_attention', count(*) filter (where status = 'needs_attention'),
    'interviews', count(*) filter (where status = 'interview'),
    'offers', count(*) filter (where status in ('offer', 'hired')),
    'applications_this_week', count(*) filter (where submitted_at >= v_week
      and status in ('email_sent', 'submitted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'))
  ) into v_apps
  from public.application_records
  where user_id = v_user;

  return v_jobs || v_apps || jsonb_build_object('usage', public.compute_daily_usage(v_user));
end $$;

-- ---------------------------------------------------------------------------
-- privileges
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function
  public.check_rate_limit(text, integer, integer),
  public.daily_usage(),
  public.create_application(uuid, text, boolean),
  public.mark_application_ready(uuid, boolean),
  public.return_application_to_review(uuid),
  public.set_application_status(uuid, text, text),
  public.resolve_unconfirmed(uuid, text),
  public.create_batch(text, uuid[]),
  public.approve_batch(uuid),
  public.start_batch(uuid),
  public.cancel_batch(uuid),
  public.exclude_batch_item(uuid),
  public.retry_batch_item(uuid),
  public.enqueue_discovery(),
  public.dashboard_stats()
to authenticated;

grant execute on all functions in schema public to service_role;
