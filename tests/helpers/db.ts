import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(__dirname, "..", "..");
const migrationsDir = path.join(root, "supabase", "migrations");

export function listMigrations(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

/** Fresh in-process Postgres with the Supabase stub and every migration applied. */
export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(readFileSync(path.join(__dirname, "supabase-stub.sql"), "utf8"));
  for (const file of listMigrations()) {
    try {
      await db.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
  }
  return db;
}

export async function createUser(db: PGlite, email: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "insert into auth.users (email) values ($1) returning id",
    [email],
  );
  return res.rows[0].id;
}

/** Runs `fn` as the given Supabase role, the way PostgREST would for a request. */
export async function asRole<T>(
  db: PGlite,
  role: "authenticated" | "anon" | "service_role",
  userId: string | null,
  fn: (q: <R>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? ""]);
    await tx.exec(`set local role ${role}`);
    const q = async <R,>(sql: string, params: unknown[] = []) =>
      (await tx.query<R>(sql, params)).rows;
    return fn(q);
  }) as Promise<T>;
}

export const asUser = <T,>(
  db: PGlite,
  userId: string,
  fn: (q: <R>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>,
) => asRole(db, "authenticated", userId, fn);

export const asService = <T,>(
  db: PGlite,
  fn: (q: <R>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>,
) => asRole(db, "service_role", null, fn);

let jobSeq = 0;

/** Inserts a job plus a match row for the user (service-role path, as the worker does). */
export async function seedJobForUser(
  db: PGlite,
  userId: string,
  overrides: Record<string, unknown> = {},
): Promise<{ jobId: string; dedupeKey: string }> {
  jobSeq += 1;
  const job = {
    source: "greenhouse",
    external_id: `ext-${jobSeq}`,
    dedupe_key: `acme|engineer ${jobSeq}|dubai`,
    title: `Engineer ${jobSeq}`,
    company: "Acme",
    company_key: "acme",
    application_method: "email",
    contact_email: "jobs@acme.test",
    contact_email_status: "listed_in_posting",
    application_url: "https://boards.greenhouse.io/acme/jobs/1",
    ...overrides,
  };
  const cols = Object.keys(job);
  const res = await db.query<{ id: string; dedupe_key: string }>(
    `insert into public.jobs (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})
     returning id, dedupe_key`,
    Object.values(job),
  );
  const jobId = res.rows[0].id;
  await db.query(
    `insert into public.job_matches (user_id, job_id, score, deterministic_score) values ($1, $2, 70, 70)`,
    [userId, jobId],
  );
  return { jobId, dedupeKey: res.rows[0].dedupe_key };
}

export async function seedResume(db: PGlite, userId: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into public.resumes (user_id, storage_path, original_filename, mime_type, size_bytes, sha256, is_default)
     values ($1, $2, 'cv.pdf', 'application/pdf', 1000, $3, true) returning id`,
    [userId, `${userId}/cv.pdf`, `sha-${userId}`],
  );
  return res.rows[0].id;
}
