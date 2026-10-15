import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asRole, asService, asUser, createTestDb, createUser, seedJobForUser, seedResume } from "../helpers/db";

let db: PGlite;
let alice: string;
let bob: string;

beforeAll(async () => {
  db = await createTestDb();
  alice = await createUser(db, "alice@example.test");
  bob = await createUser(db, "bob@example.test");
});

describe("schema bootstrap", () => {
  it("creates a users row and default preferences for every new auth user", async () => {
    const users = await db.query("select id from public.users where id = $1", [alice]);
    const prefs = await db.query<{ discovery_frequency: string; daily_email_limit: number | null }>(
      "select discovery_frequency, daily_email_limit from public.job_preferences where user_id = $1",
      [alice],
    );
    expect(users.rows).toHaveLength(1);
    expect(prefs.rows[0].discovery_frequency).toBe("manual");
  });

  it("starts every account with the built-in job feeds on, so a search needs no setup", async () => {
    const sources = await db.query<{ provider: string; active: boolean }>(
      "select provider, active from public.job_sources where user_id = $1 order by provider",
      [alice],
    );
    expect(sources.rows.map((r) => r.provider)).toEqual(["adzuna", "arbeitnow", "himalayas", "hn_hiring", "jobicy", "jooble", "remoteok", "remotive", "themuse", "weworkremotely", "workingnomads"]);
    expect(sources.rows.every((r) => r.active)).toBe(true);
    const prefs = await db.query<{ remote_worldwide: boolean }>("select remote_worldwide from public.job_preferences where user_id = $1", [alice]);
    expect(prefs.rows[0].remote_worldwide).toBe(true);

    // The user can switch a feed off, and it stays off.
    await asUser(db, alice, (q) => q("update public.job_sources set active = false where provider = 'arbeitnow'"));
    await asService(db, (q) => q("select public.ensure_default_sources($1)", [alice]));
    const after = await db.query<{ active: boolean }>("select active from public.job_sources where user_id = $1 and provider = 'arbeitnow'", [alice]);
    expect(after.rows[0].active).toBe(false);
    await asUser(db, alice, (q) => q("update public.job_sources set active = true where provider = 'arbeitnow'"));

    await expect(asUser(db, alice, (q) => q("select public.ensure_default_sources($1)", [bob]))).rejects.toThrow(/permission denied/);
  });

  it("enables row level security on every public table", async () => {
    const res = await db.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
    );
    expect(res.rows.map((r) => r.relname)).toEqual([]);
  });

  it("starts with no jobs, applications, or emails (no seeded demo data)", async () => {
    for (const table of ["jobs", "job_matches", "application_records", "application_emails", "resumes"]) {
      const res = await db.query<{ n: number }>(`select count(*)::int as n from public.${table}`);
      expect(res.rows[0].n, table).toBe(0);
    }
  });

  it("grants the anon role nothing", async () => {
    const res = await db.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'v')
         and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert'))`,
    );
    expect(res.rows).toEqual([]);
    await expect(asRole(db, "anon", null, (q) => q("select * from public.jobs"))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("user isolation", () => {
  let aliceJob: string;

  beforeAll(async () => {
    await seedResume(db, alice);
    await seedResume(db, bob);
    aliceJob = (await seedJobForUser(db, alice)).jobId;
    await seedJobForUser(db, bob);
    await db.query(
      `insert into public.candidate_profiles (user_id, full_name) values ($1, 'Alice'), ($2, 'Bob')`,
      [alice, bob],
    );
    await asUser(db, alice, (q) => q("select public.create_application($1, 'email')", [aliceJob]));
  });

  it("only returns the caller's own rows", async () => {
    const tables = [
      "resumes",
      "candidate_profiles",
      "job_preferences",
      "job_matches",
      "application_records",
      "application_emails",
      "audit_logs",
    ];
    for (const table of tables) {
      const rows = await asUser(db, bob, (q) => q<{ user_id: string }>(`select user_id from public.${table}`));
      expect(rows.every((r) => r.user_id === bob), `${table} leaked another user's rows`).toBe(true);
    }
    const apps = await asUser(db, bob, (q) => q("select id from public.application_records"));
    expect(apps).toHaveLength(0);
  });

  it("hides jobs the user has no match for", async () => {
    const visible = await asUser(db, bob, (q) => q<{ id: string }>("select id from public.jobs"));
    expect(visible.map((j) => j.id)).not.toContain(aliceJob);
    expect(visible).toHaveLength(1);
    const feed = await asUser(db, bob, (q) => q<{ user_id: string }>("select user_id from public.job_feed"));
    expect(feed.every((r) => r.user_id === bob)).toBe(true);
  });

  it("rejects writing a row owned by someone else", async () => {
    await expect(
      asUser(db, bob, (q) =>
        q(
          `insert into public.resumes (user_id, storage_path, original_filename, mime_type, size_bytes, sha256)
           values ($1, 'x', 'x.pdf', 'application/pdf', 10, 'zzz')`,
          [alice],
        ),
      ),
    ).rejects.toThrow(/row-level security/);

    const updated = await asUser(db, bob, (q) =>
      q("update public.candidate_profiles set full_name = 'Hacked' where user_id = $1 returning id", [alice]),
    );
    expect(updated).toHaveLength(0);
    const check = await db.query<{ full_name: string }>(
      "select full_name from public.candidate_profiles where user_id = $1",
      [alice],
    );
    expect(check.rows[0].full_name).toBe("Alice");
  });

  it("refuses to start an application on another user's job", async () => {
    await expect(
      asUser(db, bob, (q) => q("select public.create_application($1, 'email')", [aliceJob])),
    ).rejects.toThrow(/JOB_NOT_FOUND/);
  });
});

describe("privileged state is not client-writable", () => {
  it("never exposes token ciphertext to a signed-in user", async () => {
    await expect(asUser(db, alice, (q) => q("select * from public.integration_secrets"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, alice, (q) =>
        q("insert into public.integration_connections (user_id, provider) values ($1, 'gmail')", [alice]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("blocks direct changes to application status, send state, and scores", async () => {
    await expect(
      asUser(db, alice, (q) => q("update public.application_records set status = 'email_sent'")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, alice, (q) => q("update public.application_emails set send_status = 'sent', gmail_message_id = 'x'")),
    ).rejects.toThrow(/permission denied/);
    await expect(asUser(db, alice, (q) => q("update public.job_matches set score = 100"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, alice, (q) => q("update public.automation_batch_items set status = 'succeeded'")),
    ).rejects.toThrow(/permission denied/);
    await expect(asUser(db, alice, (q) => q("delete from public.audit_logs"))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("lets a user edit a draft email but not one that is queued", async () => {
    const edited = await asUser(db, alice, (q) =>
      q("update public.application_emails set subject = 'Hello' returning id"),
    );
    expect(edited).toHaveLength(1);
    await db.query("update public.application_emails set send_status = 'queued' where user_id = $1", [alice]);
    const blocked = await asUser(db, alice, (q) =>
      q("update public.application_emails set subject = 'Changed' returning id"),
    );
    expect(blocked).toHaveLength(0);
    await db.query("update public.application_emails set send_status = 'draft' where user_id = $1", [alice]);
  });

  it("lets users flag their own matches", async () => {
    const rows = await asUser(db, alice, (q) =>
      q("update public.job_matches set saved = true, feedback = 'relevant' returning id"),
    );
    expect(rows).toHaveLength(1);
  });

  it("reserves worker functions for the service role", async () => {
    await expect(
      asUser(db, alice, (q) => q("select * from public.claim_batch_item('w', 'email')")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, alice, (q) => q("select public.worker_record_outcome(gen_random_uuid(), 'succeeded')")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, alice, (q) => q("select public.compute_daily_usage($1)", [bob])),
    ).rejects.toThrow(/permission denied/);
    const ok = await asService(db, (q) => q("select * from public.claim_batch_item('w', 'email')"));
    expect(ok).toHaveLength(0);
  });

  it("scopes storage objects to the owner's folder", async () => {
    await db.query("insert into storage.objects (bucket_id, name) values ('resumes', $1), ('resumes', $2)", [
      `${alice}/cv.pdf`,
      `${bob}/cv.pdf`,
    ]);
    const rows = await asUser(db, bob, (q) => q<{ name: string }>("select name from storage.objects"));
    expect(rows.map((r) => r.name)).toEqual([`${bob}/cv.pdf`]);
    await expect(
      asUser(db, bob, (q) =>
        q("insert into storage.objects (bucket_id, name) values ('resumes', $1)", [`${alice}/evil.pdf`]),
      ),
    ).rejects.toThrow(/row-level security/);
    const buckets = await db.query<{ public: boolean }>("select public from storage.buckets");
    expect(buckets.rows.every((b) => b.public === false)).toBe(true);
  });
});
