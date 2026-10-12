import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { asService, asUser, createTestDb, createUser, seedJobForUser, seedResume } from "../helpers/db";

let db: PGlite;
let user: string;

beforeEach(async () => {
  db = await createTestDb();
  user = await createUser(db, "queue@example.test");
  await seedResume(db, user);
  // Tests drive the clock by back-dating locks, so keep the delay at its minimum.
  await db.query("update public.job_preferences set min_action_delay_seconds = 5 where user_id = $1", [user]);
});

type Item = { id: string; status: string; application_id: string; batch_id: string; last_error: string | null };

async function readyEmailApp(overrides: Record<string, unknown> = {}): Promise<string> {
  const { jobId } = await seedJobForUser(db, user, overrides);
  return asUser(db, user, async (q) => {
    const [app] = await q<{ id: string }>("select * from public.create_application($1, 'email')", [jobId]);
    await q("update public.application_emails set subject = 'Application', body = 'Body' where application_id = $1", [
      app.id,
    ]);
    await q("select public.mark_application_ready($1)", [app.id]);
    return app.id;
  });
}

const rpc = (sql: string, params: unknown[] = []) => asUser(db, user, (q) => q(sql, params));

async function startedBatch(appIds: string[], type = "email"): Promise<string> {
  const [{ id }] = await asUser(db, user, (q) =>
    q<{ id: string }>("select public.create_batch($1, $2::uuid[]) as id", [type, appIds]),
  );
  await rpc("select public.approve_batch($1)", [id]);
  await rpc("select public.start_batch($1)", [id]);
  return id;
}

const claim = (type = "email", cap: number | null = null) =>
  asService(db, async (q) => (await q<Item>("select * from public.claim_batch_item('worker-1', $1, $2)", [type, cap]))[0]);

const succeed = (itemId: string) =>
  asService(db, (q) =>
    q(
      `select public.worker_record_outcome($1, 'succeeded', 'email_sent', 'sent', null, null,
        'gmail-msg-1', 'gmail-thread-1', 'provider_confirmed', '{"gmail_message_id":"gmail-msg-1"}'::jsonb)`,
      [itemId],
    ),
  );

/** Pretend the previous action happened long ago so the min-delay gate is not what we are testing. */
const ageLocks = () => db.query("update public.automation_batch_items set locked_at = now() - interval '1 hour'");

const appStatus = async (id: string) =>
  (await db.query<{ status: string }>("select status from public.application_records where id = $1", [id])).rows[0]
    .status;

describe("approval gate", () => {
  it("does not dispatch anything until the batch is approved and started", async () => {
    const appId = await readyEmailApp();
    const [{ id: batch }] = await asUser(db, user, (q) =>
      q<{ id: string }>("select public.create_batch('email', $1::uuid[]) as id", [[appId]]),
    );
    expect(await claim()).toBeUndefined();
    await expect(rpc("select public.start_batch($1)", [batch])).rejects.toThrow(/BATCH_NOT_APPROVED/);

    await rpc("select public.approve_batch($1)", [batch]);
    expect(await claim()).toBeUndefined();
    expect(await appStatus(appId)).toBe("ready_to_apply");

    await rpc("select public.start_batch($1)", [batch]);
    expect(await appStatus(appId)).toBe("queued");
    expect((await claim())?.application_id).toBe(appId);
  });

  it("refuses to hold a batch in a running state without an approval timestamp", async () => {
    const appId = await readyEmailApp();
    const [{ id: batch }] = await asUser(db, user, (q) =>
      q<{ id: string }>("select public.create_batch('email', $1::uuid[]) as id", [[appId]]),
    );
    await expect(db.query("update public.automation_batches set status = 'running' where id = $1", [batch])).rejects.toThrow(
      /running_requires_approval/,
    );
  });

  it("keeps applications that are not ready visible as skipped items", async () => {
    const readyApp = await readyEmailApp();
    const { jobId } = await seedJobForUser(db, user);
    const [draft] = await asUser(db, user, (q) =>
      q<{ id: string }>("select * from public.create_application($1, 'email')", [jobId]),
    );
    const [{ id: batch }] = await asUser(db, user, (q) =>
      q<{ id: string }>("select public.create_batch('email', $1::uuid[]) as id", [[readyApp, draft.id]]),
    );
    const items = await db.query<Item>(
      "select application_id, status, last_error from public.automation_batch_items where batch_id = $1",
      [batch],
    );
    expect(items.rows).toHaveLength(2);
    const skipped = items.rows.find((i) => i.application_id === draft.id)!;
    expect(skipped.status).toBe("skipped");
    expect(skipped.last_error).toMatch(/Not ready/);
  });

  it("rejects application ids that do not belong to the caller", async () => {
    const other = await createUser(db, "other@example.test");
    await seedResume(db, other);
    const appId = await readyEmailApp();
    await expect(
      asUser(db, other, (q) => q("select public.create_batch('email', $1::uuid[])", [[appId]])),
    ).rejects.toThrow(/UNKNOWN_APPLICATION/);
  });
});

describe("outcome recording", () => {
  it("moves a confirmed send to email_sent atomically with its evidence", async () => {
    const appId = await readyEmailApp();
    const batch = await startedBatch([appId]);
    const item = await claim();
    expect(await appStatus(appId)).toBe("sending");
    await succeed(item.id);

    const app = await db.query<{ status: string; confirmation_status: string; submitted_at: string | null }>(
      "select status, confirmation_status, submitted_at from public.application_records where id = $1",
      [appId],
    );
    expect(app.rows[0].status).toBe("email_sent");
    expect(app.rows[0].confirmation_status).toBe("provider_confirmed");
    expect(app.rows[0].submitted_at).not.toBeNull();

    const email = await db.query<{ send_status: string; gmail_message_id: string; gmail_thread_id: string }>(
      "select send_status, gmail_message_id, gmail_thread_id from public.application_emails where application_id = $1",
      [appId],
    );
    expect(email.rows[0]).toEqual({
      send_status: "sent",
      gmail_message_id: "gmail-msg-1",
      gmail_thread_id: "gmail-thread-1",
    });

    const b = await db.query<{ status: string }>("select status from public.automation_batches where id = $1", [batch]);
    expect(b.rows[0].status).toBe("completed");
    const audit = await db.query<{ action: string }>("select action from public.audit_logs where user_id = $1", [user]);
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(["application.created", "batch.approved", "batch.started", "automation.item_succeeded"]),
    );
  });

  it("rolls everything back if the outcome would be an illegal transition", async () => {
    const appId = await readyEmailApp();
    await startedBatch([appId]);
    const item = await claim();
    // "submitted" is not reachable from "sending" (that is the form path).
    await expect(
      asService(db, (q) =>
        q("select public.worker_record_outcome($1, 'succeeded', 'submitted', 'sent', null, null, 'm1', 't1', 'provider_confirmed')", [
          item.id,
        ]),
      ),
    ).rejects.toThrow(/INVALID_STATUS_TRANSITION/);
    const email = await db.query<{ send_status: string; gmail_message_id: string | null }>(
      "select send_status, gmail_message_id from public.application_emails where application_id = $1",
      [appId],
    );
    expect(email.rows[0]).toEqual({ send_status: "queued", gmail_message_id: null });
    expect(await appStatus(appId)).toBe("sending");
  });

  it("does not hand the same item to two workers", async () => {
    const appId = await readyEmailApp();
    await startedBatch([appId]);
    expect(await claim()).toBeDefined();
    expect(await claim()).toBeUndefined();
  });
});

describe("server-side limits", () => {
  it("stops at the daily email limit and counts only real usage", async () => {
    await db.query("update public.job_preferences set daily_email_limit = 1 where user_id = $1", [user]);
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    await startedBatch([a, b]);

    const first = await claim();
    await succeed(first.id);
    await ageLocks();
    expect(await claim()).toBeUndefined();

    const usage = await asUser(db, user, (q) => q<{ u: Record<string, number> }>("select public.daily_usage() as u"));
    expect(usage[0].u.email_confirmed).toBe(1);
    expect(usage[0].u.email_used).toBe(1);

    await db.query("update public.job_preferences set daily_email_limit = 2 where user_id = $1", [user]);
    expect(await claim()).toBeDefined();
  });

  it("applies the provider cap even when the user chose unlimited", async () => {
    await db.query("update public.job_preferences set daily_email_limit = null where user_id = $1", [user]);
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    await startedBatch([a, b]);
    const first = await claim("email", 1);
    await succeed(first.id);
    await ageLocks();
    expect(await claim("email", 1)).toBeUndefined();
    expect(await claim("email", 5)).toBeDefined();
  });

  it("enforces the combined limit across emails and forms", async () => {
    await db.query("update public.job_preferences set daily_combined_limit = 1 where user_id = $1", [user]);
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    await startedBatch([a, b]);
    const first = await claim();
    await succeed(first.id);
    await ageLocks();
    expect(await claim()).toBeUndefined();
  });

  it("counts an unconfirmed send against the limit", async () => {
    await db.query("update public.job_preferences set daily_email_limit = 1 where user_id = $1", [user]);
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    await startedBatch([a, b]);
    const first = await claim();
    await asService(db, (q) =>
      q(
        "select public.worker_record_outcome($1, 'needs_attention', 'submission_unconfirmed', 'uncertain', 'timeout', null, null, null, 'unconfirmed')",
        [first.id],
      ),
    );
    await ageLocks();
    expect(await claim()).toBeUndefined();
  });

  it("enforces the minimum delay between actions", async () => {
    await db.query("update public.job_preferences set min_action_delay_seconds = 600 where user_id = $1", [user]);
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    await startedBatch([a, b]);
    const first = await claim();
    await succeed(first.id);
    expect(await claim()).toBeUndefined();
    await ageLocks();
    expect(await claim()).toBeDefined();
  });

  it("honours pause and the emergency stop", async () => {
    const a = await readyEmailApp();
    await startedBatch([a]);
    await db.query("update public.job_preferences set automation_paused = true where user_id = $1", [user]);
    expect(await claim()).toBeUndefined();
    await db.query(
      "update public.job_preferences set automation_paused = false, emergency_stop = true where user_id = $1",
      [user],
    );
    expect(await claim()).toBeUndefined();
    await db.query("update public.job_preferences set emergency_stop = false where user_id = $1", [user]);
    expect(await claim()).toBeDefined();
  });

  it("respects preferred sending hours in the user's timezone", async () => {
    const a = await readyEmailApp();
    await startedBatch([a]);
    const [{ h }] = (await db.query<{ h: number }>("select public.user_local_hour('Asia/Dubai') as h")).rows;
    const closedStart = (h + 2) % 24;
    const closedEnd = (h + 3) % 24;
    await db.query(
      "update public.job_preferences set timezone = 'Asia/Dubai', sending_hours_start = $2, sending_hours_end = $3 where user_id = $1",
      [user, closedStart, closedEnd],
    );
    expect(await claim()).toBeUndefined();
    await db.query(
      "update public.job_preferences set sending_hours_start = $2, sending_hours_end = $3 where user_id = $1",
      [user, h, (h + 1) % 24],
    );
    expect(await claim()).toBeDefined();
  });

  it("survives an invalid timezone instead of stalling the queue", async () => {
    await db.query("update public.job_preferences set timezone = 'Not/AZone' where user_id = $1", [user]);
    const a = await readyEmailApp();
    await startedBatch([a]);
    expect(await claim()).toBeDefined();
  });
});

describe("cancellation, retry and reconciliation", () => {
  it("returns unstarted work to ready when a batch is cancelled", async () => {
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    const batch = await startedBatch([a, b]);
    const inFlight = await claim();
    await rpc("select public.cancel_batch($1)", [batch]);

    const other = inFlight.application_id === a ? b : a;
    expect(await appStatus(other)).toBe("ready_to_apply");
    expect(await appStatus(inFlight.application_id)).toBe("sending");
    const email = await db.query<{ send_status: string }>(
      "select send_status from public.application_emails where application_id = $1",
      [other],
    );
    expect(email.rows[0].send_status).toBe("draft");

    // The in-flight send still records its real result afterwards.
    await succeed(inFlight.id);
    expect(await appStatus(inFlight.application_id)).toBe("email_sent");
  });

  it("allows retrying a definitive failure without touching confirmed sends", async () => {
    const a = await readyEmailApp();
    await startedBatch([a]);
    const item = await claim();
    await asService(db, (q) =>
      q("select public.worker_record_outcome($1, 'failed', 'failed', 'failed', 'Recipient address rejected')", [item.id]),
    );
    expect(await appStatus(a)).toBe("failed");
    await rpc("select public.retry_batch_item($1)", [item.id]);
    expect(await appStatus(a)).toBe("queued");
    await ageLocks();
    const again = await claim();
    expect(again.id).toBe(item.id);
    await succeed(again.id);
    await expect(rpc("select public.retry_batch_item($1)", [item.id])).rejects.toThrow(/ITEM_NOT_RETRYABLE/);
  });

  it("never re-queues an uncertain send until a person resolves it", async () => {
    const a = await readyEmailApp();
    await startedBatch([a]);
    const item = await claim();
    await asService(db, (q) =>
      q(
        "select public.worker_record_outcome($1, 'needs_attention', 'submission_unconfirmed', 'uncertain', 'Gmail timed out', null, null, null, 'unconfirmed')",
        [item.id],
      ),
    );
    expect(await appStatus(a)).toBe("submission_unconfirmed");
    await expect(rpc("select public.retry_batch_item($1)", [item.id])).rejects.toThrow(/ITEM_NOT_RETRYABLE/);
    await ageLocks();
    expect(await claim()).toBeUndefined();

    await rpc("select public.resolve_unconfirmed($1, 'not_submitted')", [a]);
    expect(await appStatus(a)).toBe("failed");
    await rpc("select public.retry_batch_item($1)", [item.id]);
    expect(await appStatus(a)).toBe("queued");
  });

  it("lets a person confirm an uncertain result, which moves it to applied", async () => {
    const a = await readyEmailApp();
    await startedBatch([a]);
    const item = await claim();
    await asService(db, (q) =>
      q(
        "select public.worker_record_outcome($1, 'needs_attention', 'submission_unconfirmed', 'uncertain', 'timeout', null, null, null, 'unconfirmed')",
        [item.id],
      ),
    );
    await rpc("select public.resolve_unconfirmed($1, 'confirmed')", [a]);
    const app = await db.query<{ status: string; confirmation_status: string }>(
      "select status, confirmation_status from public.application_records where id = $1",
      [a],
    );
    expect(app.rows[0]).toEqual({ status: "email_sent", confirmation_status: "user_confirmed" });
  });

  it("lets the user pull one item out of a batch before it runs", async () => {
    const a = await readyEmailApp();
    const b = await readyEmailApp();
    const batch = await startedBatch([a, b]);
    const items = await db.query<Item>("select id, application_id from public.automation_batch_items where batch_id = $1", [
      batch,
    ]);
    const target = items.rows.find((i) => i.application_id === b)!;
    await rpc("select public.exclude_batch_item($1)", [target.id]);
    expect(await appStatus(b)).toBe("ready_to_apply");
    expect((await claim()).application_id).toBe(a);
  });
});

describe("form batches", () => {
  async function readyFormApp(): Promise<string> {
    const { jobId } = await seedJobForUser(db, user, { application_method: "form", contact_email: null });
    return asUser(db, user, async (q) => {
      const [app] = await q<{ id: string }>("select * from public.create_application($1, 'form')", [jobId]);
      await q("select public.mark_application_ready($1)", [app.id]);
      return app.id;
    });
  }

  it("moves a confirmed form submission to submitted", async () => {
    const a = await readyFormApp();
    await startedBatch([a], "form");
    const item = await claim("form");
    expect(await appStatus(a)).toBe("submitting");
    await asService(db, (q) =>
      q(
        `select public.worker_record_outcome($1, 'succeeded', 'submitted', null, null, null, null, null,
          'page_confirmed', '{"confirmation_text":"Thank you for applying"}'::jsonb)`,
        [item.id],
      ),
    );
    expect(await appStatus(a)).toBe("submitted");
  });

  it("runs a preflight without approval and without changing application status", async () => {
    const a = await readyFormApp();
    const [{ id: batch }] = await asUser(db, user, (q) =>
      q<{ id: string }>("select public.create_batch('form_preflight', $1::uuid[]) as id", [[a]]),
    );
    const item = await claim("form_preflight");
    expect(item.batch_id).toBe(batch);
    expect(await appStatus(a)).toBe("ready_to_apply");
  });

  it("limits concurrent browser sessions", async () => {
    const a = await readyFormApp();
    const b = await readyFormApp();
    await startedBatch([a, b], "form");
    expect(await claim("form")).toBeDefined();
    await ageLocks();
    expect(await claim("form")).toBeUndefined();
  });

  it("keeps an email application out of a form batch", async () => {
    const emailApp = await readyEmailApp();
    const [{ id: batch }] = await asUser(db, user, (q) =>
      q<{ id: string }>("select public.create_batch('form', $1::uuid[]) as id", [[emailApp]]),
    );
    const items = await db.query<Item>("select status, last_error from public.automation_batch_items where batch_id = $1", [
      batch,
    ]);
    expect(items.rows[0].status).toBe("skipped");
  });
});

describe("discovery scheduling", () => {
  it("never queues two active runs for one user", async () => {
    const first = await rpc("select public.enqueue_discovery() as id");
    const second = await rpc("select public.enqueue_discovery() as id");
    expect(second).toEqual(first);
    await expect(
      db.query("insert into public.discovery_runs (user_id, trigger) values ($1, 'scheduled')", [user]),
    ).rejects.toThrow(/duplicate key/);
  });

  it("schedules runs only when due and only for confirmed profiles", async () => {
    await db.query("update public.job_preferences set discovery_frequency = 'hourly' where user_id = $1", [user]);
    const none = await asService(db, (q) => q<{ n: number }>("select public.enqueue_due_discoveries() as n"));
    expect(none[0].n).toBe(0);

    await db.query("insert into public.candidate_profiles (user_id, confirmed_at) values ($1, now())", [user]);
    const one = await asService(db, (q) => q<{ n: number }>("select public.enqueue_due_discoveries() as n"));
    expect(one[0].n).toBe(1);
    const again = await asService(db, (q) => q<{ n: number }>("select public.enqueue_due_discoveries() as n"));
    expect(again[0].n).toBe(0);

    const claimed = await asService(db, (q) => q<{ status: string }>("select * from public.claim_discovery_run('w1')"));
    expect(claimed[0].status).toBe("running");
    const empty = await asService(db, (q) => q("select * from public.claim_discovery_run('w2')"));
    expect(empty).toHaveLength(0);
  });
});

describe("dashboard and rate limiting", () => {
  it("reports zeros for an empty account", async () => {
    const fresh = await createUser(db, "fresh@example.test");
    const [{ s }] = await asUser(db, fresh, (q) => q<{ s: Record<string, number> }>("select public.dashboard_stats() as s"));
    for (const key of [
      "total_discovered",
      "new_matching",
      "saved",
      "ready_to_apply",
      "emails_sent",
      "forms_submitted",
      "awaiting_confirmation",
      "failed",
      "interviews",
      "offers",
      "applications_this_week",
    ]) {
      expect(s[key], key).toBe(0);
    }
  });

  it("derives every counter from persisted records", async () => {
    const a = await readyEmailApp();
    await readyEmailApp();
    await startedBatch([a]);
    await succeed((await claim()).id);
    const [{ s }] = await asUser(db, user, (q) => q<{ s: Record<string, number> }>("select public.dashboard_stats() as s"));
    expect(s.total_discovered).toBe(2);
    expect(s.emails_sent).toBe(1);
    expect(s.ready_to_apply).toBe(1);
    expect(s.applications_this_week).toBe(1);
    expect(s.forms_submitted).toBe(0);
  });

  it("limits request bursts per user", async () => {
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      const [{ ok }] = await asUser(db, user, (q) =>
        q<{ ok: boolean }>("select public.check_rate_limit('test', 3, 3600) as ok"),
      );
      results.push(ok);
    }
    expect(results).toEqual([true, true, true, false]);
  });
});
