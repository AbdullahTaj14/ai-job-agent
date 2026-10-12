import { requireUserApi } from "@/lib/auth/dal";
import { api, enforceRateLimit } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";

const TABLES = [
  "candidate_profiles",
  "resumes",
  "job_preferences",
  "job_sources",
  "job_matches",
  "application_records",
  "application_events",
  "application_emails",
  "application_form_runs",
  "approved_answers",
  "automation_batches",
  "automation_batch_items",
  "integration_connections",
  "discovery_runs",
  "audit_logs",
] as const;

/**
 * Everything the app holds about the signed-in user, as one JSON download.
 * Read through the user's own client, so row-level security bounds it.
 * OAuth tokens are not included: that table is not readable by any user.
 */
export const GET = api(async () => {
  const user = await requireUserApi();
  await enforceRateLimit("export", 5, 3600);
  const supabase = await createClient();

  const data: Record<string, unknown> = {};
  for (const table of TABLES) {
    const { data: rows } = await supabase.from(table).select("*").limit(10_000);
    data[table] = rows ?? [];
  }
  const jobIds = [...new Set(((data.job_matches as { job_id: string }[]) ?? []).map((m) => m.job_id))];
  const jobs: unknown[] = [];
  for (let i = 0; i < jobIds.length; i += 200) {
    const { data: rows } = await supabase.from("jobs").select("*").in("id", jobIds.slice(i, i + 200));
    jobs.push(...(rows ?? []));
  }
  data.jobs = jobs;

  await supabase.from("audit_logs").insert({ user_id: user.id, action: "data.exported", resource_type: "user", resource_id: user.id });
  return new Response(JSON.stringify({ exported_at: new Date().toISOString(), user: { id: user.id, email: user.email }, ...data }, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="job-agent-export-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
});
