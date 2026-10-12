import { requireUserApi } from "@/lib/auth/dal";
import type { BatchItemRow, BatchRow, DiscoveryRunRow } from "@/lib/db/types";
import { api } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";

/**
 * What the progress panels poll. Every number here is counted from persisted
 * rows at the moment of the request; nothing is estimated or animated.
 */
export const GET = api(async (request: Request) => {
  await requireUserApi();
  const scope = new URL(request.url).searchParams.get("scope");
  const supabase = await createClient();

  if (scope === "discovery") {
    const { data } = await supabase
      .from("discovery_runs")
      .select("id, trigger, status, stage, source_results, jobs_seen, jobs_new, jobs_matched, error, created_at, started_at, completed_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return Response.json({ run: (data as DiscoveryRunRow | null) ?? null });
  }

  const types: BatchRow["batch_type"][] = scope === "email" ? ["email"] : scope === "form" ? ["form", "form_preflight"] : ["email", "form", "form_preflight"];
  const { data: batches } = await supabase
    .from("automation_batches")
    .select("id, batch_type, status, approved_at, started_at, completed_at, created_at")
    .in("batch_type", types)
    .in("status", ["draft", "approved", "running"])
    .order("created_at", { ascending: false })
    .limit(5);
  const rows = (batches as BatchRow[] | null) ?? [];
  const { data: items } = rows.length
    ? await supabase.from("automation_batch_items").select("batch_id, status").in("batch_id", rows.map((b) => b.id))
    : { data: [] };

  const active = rows.map((batch) => {
    const counts: Record<string, number> = {};
    for (const item of (items as Pick<BatchItemRow, "batch_id" | "status">[] | null) ?? []) {
      if (item.batch_id === batch.id) counts[item.status] = (counts[item.status] ?? 0) + 1;
    }
    return { ...batch, counts };
  });
  const { data: usage } = await supabase.rpc("daily_usage");
  return Response.json({ batches: active, usage });
});
