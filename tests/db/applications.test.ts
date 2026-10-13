import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { APPLICATION_STATUSES, TRANSITIONS } from "@/lib/applications/state";
import { asUser, createTestDb, createUser, seedJobForUser, seedResume } from "../helpers/db";

let db: PGlite;
let user: string;

beforeAll(async () => {
  db = await createTestDb();
  user = await createUser(db, "candidate@example.test");
  await seedResume(db, user);
});

type App = { id: string; status: string; attempt_number: number; application_key: string };

const createApp = (jobId: string, method = "email", reapply = false) =>
  asUser(db, user, async (q) => {
    const rows = await q<App>("select * from public.create_application($1, $2, $3)", [jobId, method, reapply]);
    return rows[0];
  });

const setStatus = (id: string, status: string, extra = "") =>
  db.query(`update public.application_records set status = $2 ${extra} where id = $1`, [id, status]);

describe("state machine", () => {
  it("matches the TypeScript transition map exactly", async () => {
    const res = await db.query<{ from_status: string; to_status: string }>(
      "select from_status, to_status from public.application_status_transitions",
    );
    const fromDb = new Set(res.rows.map((r) => `${r.from_status}>${r.to_status}`));
    const fromTs = new Set(
      APPLICATION_STATUSES.flatMap((from) => TRANSITIONS[from].map((to) => `${from}>${to}`)),
    );
    expect([...fromDb].sort()).toEqual([...fromTs].sort());
  });

  it("rejects an illegal jump even from a privileged connection", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await expect(setStatus(app.id, "email_sent", ", confirmation_status = 'provider_confirmed'")).rejects.toThrow(
      /INVALID_STATUS_TRANSITION/,
    );
  });

  it("refuses to mark an application sent without confirmation evidence", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "queued");
    await setStatus(app.id, "sending");
    await expect(setStatus(app.id, "email_sent")).rejects.toThrow(/CONFIRMATION_REQUIRED/);
    await setStatus(app.id, "email_sent", ", confirmation_status = 'provider_confirmed'");
  });

  it("refuses to mark an email row sent without a Gmail message id", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await expect(
      db.query("update public.application_emails set send_status = 'sent' where application_id = $1", [app.id]),
    ).rejects.toThrow(/sent_requires_provider_id/);
  });

  it("records every status change as history", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "needs_review");
    const events = await db.query<{ from_status: string | null; to_status: string }>(
      "select from_status, to_status from public.application_events where application_id = $1 order by id",
      [app.id],
    );
    expect(events.rows).toEqual([
      { from_status: null, to_status: "needs_review" },
      { from_status: "needs_review", to_status: "ready_to_apply" },
      { from_status: "ready_to_apply", to_status: "needs_review" },
    ]);
  });
});

describe("duplicate prevention", () => {
  it("is idempotent while an attempt is still open", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const first = await createApp(jobId);
    const second = await createApp(jobId);
    expect(second.id).toBe(first.id);
    const count = await db.query<{ n: number }>(
      "select count(*)::int as n from public.application_records where job_id = $1",
      [jobId],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("enforces one attempt per logical job with a database constraint", async () => {
    const { jobId, dedupeKey } = await seedJobForUser(db, user);
    await createApp(jobId);
    await expect(
      db.query(
        `insert into public.application_records (user_id, job_id, method, application_key) values ($1, $2, 'email', $3)`,
        [user, jobId, dedupeKey],
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it("treats the same job from a second source as the same application", async () => {
    const first = await seedJobForUser(db, user, { dedupe_key: "globex|backend engineer|riyadh" });
    const second = await seedJobForUser(db, user, {
      source: "lever",
      dedupe_key: "globex|backend engineer|riyadh",
    });
    const a = await createApp(first.jobId);
    const b = await createApp(second.jobId);
    expect(b.id).toBe(a.id);
  });

  it("blocks a new attempt while a previous one is in flight or unconfirmed", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "queued");
    await expect(createApp(jobId)).rejects.toThrow(/PRIOR_ATTEMPT_UNRESOLVED/);
    await setStatus(app.id, "sending");
    await setStatus(app.id, "submission_unconfirmed", ", confirmation_status = 'unconfirmed'");
    await expect(createApp(jobId, "email", true)).rejects.toThrow(/PRIOR_ATTEMPT_UNRESOLVED/);
  });

  it("blocks re-applying unless the user deliberately overrides", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "queued");
    await setStatus(app.id, "sending");
    await setStatus(app.id, "email_sent", ", confirmation_status = 'provider_confirmed', submitted_at = now()");

    await expect(createApp(jobId)).rejects.toThrow(/ALREADY_APPLIED/);
    const again = await createApp(jobId, "email", true);
    expect(again.id).not.toBe(app.id);
    expect(again.attempt_number).toBe(2);

    const kept = await db.query<{ status: string }>("select status from public.application_records where id = $1", [
      app.id,
    ]);
    expect(kept.rows[0].status).toBe("email_sent");
  });

  it("flags applied jobs in the feed so they leave active results", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    const before = await asUser(db, user, (q) =>
      q<{ is_applied_or_in_flight: boolean }>("select is_applied_or_in_flight from public.job_feed where job_id = $1", [
        jobId,
      ]),
    );
    expect(before[0].is_applied_or_in_flight).toBe(false);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "queued");
    await setStatus(app.id, "sending");
    await setStatus(app.id, "email_sent", ", confirmation_status = 'provider_confirmed', submitted_at = now()");
    const after = await asUser(db, user, (q) =>
      q<{ is_applied_or_in_flight: boolean; application_status: string }>(
        "select is_applied_or_in_flight, application_status from public.job_feed where job_id = $1",
        [jobId],
      ),
    );
    expect(after[0]).toEqual({ is_applied_or_in_flight: true, application_status: "email_sent" });
  });
});

describe("readiness", () => {
  const ready = (id: string, ack = false) =>
    asUser(db, user, (q) => q("select public.mark_application_ready($1, $2)", [id, ack]));

  it("requires a complete email before an application can be approved", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await expect(ready(app.id)).rejects.toThrow(/subject and body are required/);
    await asUser(db, user, (q) =>
      q("update public.application_emails set subject = 'Application', body = 'Hello' where application_id = $1", [
        app.id,
      ]),
    );
    await ready(app.id);
    const row = await db.query<{ status: string; unverified_recipient_ack: boolean }>(
      "select status, unverified_recipient_ack from public.application_records where id = $1",
      [app.id],
    );
    expect(row.rows[0]).toEqual({ status: "ready_to_apply", unverified_recipient_ack: false });
  });

  it("will not send to an unverified or edited recipient without acknowledgement", async () => {
    const { jobId } = await seedJobForUser(db, user, { contact_email_status: "unverified" });
    const app = await createApp(jobId);
    await asUser(db, user, (q) =>
      q("update public.application_emails set subject = 'S', body = 'B' where application_id = $1", [app.id]),
    );
    await expect(ready(app.id)).rejects.toThrow(/recipient is unverified/);
    await ready(app.id, true);

    const second = await seedJobForUser(db, user);
    const app2 = await createApp(second.jobId);
    await asUser(db, user, (q) =>
      q(
        "update public.application_emails set subject = 'S', body = 'B', recipient = 'someone.else@acme.test' where application_id = $1",
        [app2.id],
      ),
    );
    await expect(ready(app2.id)).rejects.toThrow(/recipient is unverified/);
  });

  it("refuses jobs that are known to be closed", async () => {
    const { jobId } = await seedJobForUser(db, user, { application_method: "form" });
    const app = await createApp(jobId, "form");
    await db.query("update public.jobs set status = 'closed' where id = $1", [jobId]);
    await expect(ready(app.id)).rejects.toThrow(/job listing is closed/);
  });
});

describe("moving an email application to a form", () => {
  const convert = (id: string, as = user) => asUser(db, as, (q) => q<{ method: string; cover_letter: string | null }>("select * from public.convert_application_to_form($1)", [id]));
  const foundForm = (jobId: string) =>
    db.query("update public.jobs set application_method = 'form', application_url = 'https://jobs.ashbyhq.com/acme/1', apply_resolved_at = now() where id = $1", [jobId]);

  it("turns an unsent email application into a form application and keeps the written message", async () => {
    const { jobId } = await seedJobForUser(db, user, { application_method: "external", contact_email: null, contact_email_status: null });
    const app = await createApp(jobId);
    await asUser(db, user, (q) => q("update public.application_emails set subject = 'S', body = 'Dear team' where application_id = $1", [app.id]));
    await foundForm(jobId);
    const rows = await convert(app.id);
    expect(rows[0]).toMatchObject({ method: "form", cover_letter: "Dear team" });
    const emails = await db.query("select 1 from public.application_emails where application_id = $1", [app.id]);
    expect(emails.rows).toHaveLength(0);
    // Running it again changes nothing.
    expect((await convert(app.id))[0].method).toBe("form");
  });

  it("refuses when the job has no application form", async () => {
    const { jobId } = await seedJobForUser(db, user, { application_method: "external" });
    const app = await createApp(jobId);
    await expect(convert(app.id)).rejects.toThrow(/no application form/);
  });

  it("refuses once an email has been attempted or the application has left review", async () => {
    const first = await seedJobForUser(db, user);
    const attempted = await createApp(first.jobId);
    await foundForm(first.jobId);
    await db.query("update public.application_emails set attempt_count = 1 where application_id = $1", [attempted.id]);
    await expect(convert(attempted.id)).rejects.toThrow(/already attempted/);

    const second = await seedJobForUser(db, user);
    const approved = await createApp(second.jobId);
    await foundForm(second.jobId);
    await setStatus(approved.id, "ready_to_apply");
    await expect(convert(approved.id)).rejects.toThrow(/NOT_CONVERTIBLE/);
  });

  it("cannot be used on another person's application", async () => {
    const other = await createUser(db, "someone-else@example.test");
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await foundForm(jobId);
    await expect(convert(app.id, other)).rejects.toThrow(/APPLICATION_NOT_FOUND/);
  });
});

describe("trash", () => {
  const withdraw = (id: string) => asUser(db, user, (q) => q("select public.set_application_status($1, 'withdrawn')", [id]));
  const restore = (id: string, as = user) => asUser(db, as, (q) => q<{ status: string }>("select * from public.restore_application($1)", [id]));

  it("restores an application that was withdrawn before anything was sent", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await withdraw(app.id);
    expect((await restore(app.id))[0].status).toBe("needs_review");
    // Only something in Trash can be restored.
    await expect(restore(app.id)).rejects.toThrow(/NOT_RESTORABLE: application is needs_review/);
  });

  it("does not restore an application that already reached the employer", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await setStatus(app.id, "ready_to_apply");
    await setStatus(app.id, "queued");
    await setStatus(app.id, "sending");
    await setStatus(app.id, "email_sent", ", confirmation_status = 'provider_confirmed', submitted_at = now()");
    await withdraw(app.id);
    await expect(restore(app.id)).rejects.toThrow(/already sent/);
  });

  it("does not restore over a newer application for the same job", async () => {
    const { jobId } = await seedJobForUser(db, user);
    const first = await createApp(jobId);
    await withdraw(first.id);
    await createApp(jobId, "email", true);
    await expect(restore(first.id)).rejects.toThrow(/newer application/);
  });

  it("cannot be used on another person's application", async () => {
    const other = await createUser(db, "trash-other@example.test");
    const { jobId } = await seedJobForUser(db, user);
    const app = await createApp(jobId);
    await withdraw(app.id);
    await expect(restore(app.id, other)).rejects.toThrow(/APPLICATION_NOT_FOUND/);
  });
});
