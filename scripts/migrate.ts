import { loadEnvConfig } from "@next/env";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";

/**
 * Applies supabase/migrations/*.sql in order, once each, inside a transaction.
 * Needs DATABASE_URL: the direct Postgres connection string from the Supabase
 * dashboard (Project Settings -> Database). Equivalent to `supabase db push`
 * for people who do not have the Supabase CLI installed.
 */
loadEnvConfig(process.cwd());

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set. Add your Supabase Postgres connection string to .env.local.");
    process.exit(1);
  }
  const dir = path.join(process.cwd(), "supabase", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const sql = postgres(url, { max: 1, onnotice: () => {} });

  try {
    // Kept out of the public schema so it is never exposed through the API.
    await sql`create schema if not exists app_private`;
    await sql`create table if not exists app_private.migrations (name text primary key, applied_at timestamptz not null default now())`;
    const applied = new Set((await sql<{ name: string }[]>`select name from app_private.migrations`).map((r) => r.name));

    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      process.stdout.write(`Applying ${file} ... `);
      await sql.begin(async (tx) => {
        await tx.unsafe(readFileSync(path.join(dir, file), "utf8"));
        await tx`insert into app_private.migrations (name) values (${file})`;
      });
      console.log("done");
      count++;
    }
    console.log(count === 0 ? "Database is already up to date." : `Applied ${count} migration${count === 1 ? "" : "s"}.`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`\nMigration failed: ${message}`);
  // Supabase's direct host (db.<ref>.supabase.co) has an IPv6 address only.
  if (/ENOTFOUND|ENETUNREACH|EHOSTUNREACH/.test(message) && /db\.[a-z0-9]+\.supabase\.co/.test(process.env.DATABASE_URL ?? "")) {
    console.error(
      "This network cannot reach Supabase's direct database host, which is IPv6-only.\n" +
        'Use the "Session pooler" connection string instead (Supabase dashboard -> Connect -> Session pooler):\n' +
        "  postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres",
    );
  }
  process.exit(1);
});
