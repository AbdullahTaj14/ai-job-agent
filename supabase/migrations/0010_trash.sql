-- Withdrawn applications live in Trash. One that was withdrawn before anything
-- was sent or submitted can be put back for review; one that reached the
-- employer cannot, because "withdrawn" is then a fact about a real application.

insert into public.application_status_transitions (from_status, to_status)
values ('withdrawn', 'needs_review')
on conflict do nothing;

create or replace function public.restore_application(p_application_id uuid)
returns public.application_records
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_app public.application_records;
begin
  select * into v_app from public.application_records
  where id = p_application_id and user_id = v_user
  for update;
  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_app.status <> 'withdrawn' then
    raise exception 'NOT_RESTORABLE: application is %', v_app.status;
  end if;

  if v_app.submitted_at is not null or v_app.confirmation_status <> 'none'
     or exists (
       select 1 from public.application_emails e
       where e.application_id = v_app.id
         and (e.gmail_message_id is not null or e.send_status in ('queued', 'sending', 'sent', 'uncertain'))
     )
     or exists (
       select 1 from public.application_form_runs r
       where r.application_id = v_app.id and r.mode = 'submit'
         and (r.run_status in ('submitted', 'unconfirmed') or r.phase = 'submit_clicked')
     )
  then
    raise exception 'NOT_RESTORABLE: this application was already sent';
  end if;

  if exists (
    select 1 from public.application_records n
    where n.user_id = v_user and n.application_key = v_app.application_key and n.attempt_number > v_app.attempt_number
  ) then
    raise exception 'NOT_RESTORABLE: a newer application for this job exists';
  end if;

  update public.application_emails set send_status = 'draft', last_error = null
  where application_id = v_app.id and send_status in ('failed', 'skipped');

  update public.application_records
  set status = 'needs_review', attention_reason = null
  where id = v_app.id
  returning * into v_app;

  perform public.write_audit(v_user, 'application.restored', 'application', v_app.id::text, 'success', '{}'::jsonb);
  return v_app;
end $$;

revoke execute on function public.restore_application(uuid) from public, anon;
grant execute on function public.restore_application(uuid) to authenticated, service_role;
