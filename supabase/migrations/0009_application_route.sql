-- A job-board listing links back to the board, not to the employer. Once the
-- employer's own application page has been found it is kept across later
-- refreshes of the feed, and an email application for a job that turned out to
-- take applications through a form can become a form application.

alter table public.jobs add column if not exists apply_resolved_at timestamptz;

create or replace function public.convert_application_to_form(p_application_id uuid)
returns public.application_records
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_app public.application_records;
  v_job public.jobs;
  v_email public.application_emails;
  v_letter text;
begin
  select * into v_app from public.application_records
  where id = p_application_id and user_id = v_user
  for update;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_app.method = 'form' then
    return v_app;
  end if;
  if v_app.status <> 'needs_review' then
    raise exception 'NOT_CONVERTIBLE: application is %', v_app.status;
  end if;

  select * into v_job from public.jobs where id = v_app.job_id;
  if v_job.application_method <> 'form' or v_job.application_url is null then
    raise exception 'NOT_CONVERTIBLE: this job has no application form';
  end if;

  select * into v_email from public.application_emails where application_id = v_app.id for update;
  if found then
    -- Only a draft that was never handed to Gmail may be dropped.
    if v_email.send_status <> 'draft' or v_email.attempt_count > 0 or v_email.gmail_message_id is not null then
      raise exception 'NOT_CONVERTIBLE: an email for this application was already attempted';
    end if;
    -- A message that was already written is kept as the cover letter.
    v_letter := nullif(btrim(v_email.body), '');
    delete from public.application_emails where id = v_email.id;
  end if;

  update public.application_records
  set method = 'form',
      cover_letter = coalesce(cover_letter, v_letter),
      unverified_recipient_ack = false,
      attention_reason = null
  where id = v_app.id
  returning * into v_app;

  insert into public.application_events (application_id, user_id, from_status, to_status, note)
  values (v_app.id, v_user, v_app.status, v_app.status,
    'Changed from an email application to a form application: the employer takes applications through a form.');
  return v_app;
end $$;

revoke execute on function public.convert_application_to_form(uuid) from public, anon;
grant execute on function public.convert_application_to_form(uuid) to authenticated, service_role;
