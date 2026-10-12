import { z } from "zod";
import { requireUserApi } from "@/lib/auth/dal";
import type { ApplicationRow, JobRow } from "@/lib/db/types";
import { HttpError, api, enforceRateLimit } from "@/lib/http";
import { HttpClient } from "@/lib/jobs/http";
import { resolveApplicationRoute } from "@/lib/jobs/resolve-apply";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 60;

// One client for every call, so requests to the same job board stay spaced out.
const http = new HttpClient();

type Job = Pick<
  JobRow,
  "id" | "source" | "source_url" | "description_text" | "application_method" | "application_url" | "ats_provider" | "form_support" | "contact_email" | "apply_resolved_at"
>;

/**
 * Works out how an email application with no address can actually be made.
 * The job board's apply link is followed to the employer's own page. If that
 * is an application form, the application moves to Form Applications; if the
 * employer's system cannot be automated, the application says so. Nothing is
 * filled in or submitted here.
 */
export const POST = api(async (_request: Request, ctx: RouteContext<"/api/applications/[id]/resolve">) => {
  const user = await requireUserApi();
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, "Application not found.");
  await enforceRateLimit("resolve", 600, 3600);

  const supabase = await createClient();
  const { data: appData } = await supabase.from("application_records").select("*").eq("id", id).maybeSingle();
  const application = appData as ApplicationRow | null;
  if (!application) throw new HttpError(404, "Application not found.");
  if (application.method !== "email") return Response.json({ outcome: "form" });
  if (application.status !== "needs_review") throw new HttpError(409, "Only applications that are still in review can be changed.");

  const { data: jobData } = await supabase
    .from("jobs")
    .select("id, source, source_url, description_text, application_method, application_url, ats_provider, form_support, contact_email, apply_resolved_at")
    .eq("id", application.job_id)
    .maybeSingle();
  const job = jobData as Job | null;
  if (!job) throw new HttpError(404, "The job for this application is no longer available.");
  if (job.contact_email) return Response.json({ outcome: "has_address" });

  const admin = createAdminClient();
  // The application is the caller's own (read through row-level security above).
  const explain = (reason: string) => admin.from("application_records").update({ attention_reason: reason }).eq("id", application.id).eq("user_id", user.id);

  let route = { method: job.application_method, url: job.application_url, system: job.ats_provider, support: job.form_support };
  if (!job.apply_resolved_at) {
    const resolved = await resolveApplicationRoute(job, http);
    if (resolved.outcome === "unavailable") {
      await explain(resolved.reason);
      return Response.json({ outcome: "unavailable", reason: resolved.reason });
    }
    const found = resolved.route;
    const { error } = await admin
      .from("jobs")
      .update({
        application_method: found.method,
        application_url: found.applicationUrl,
        ats_provider: found.atsProvider,
        form_support: found.formSupport,
        apply_resolved_at: new Date().toISOString(),
      })
      .eq("id", job.id);
    if (error) throw new HttpError(500, "Could not save where this job takes applications.");
    route = { method: found.method, url: found.applicationUrl, system: found.atsProvider, support: found.formSupport };
  }

  if (route.method !== "form") {
    const reason = `The employer takes applications through ${route.system ?? "its own site"}, which needs an account or blocks automation. Open the posting to apply there.`;
    await explain(reason);
    return Response.json({ outcome: "manual", reason, url: route.url });
  }

  const { error } = await supabase.rpc("convert_application_to_form", { p_application_id: application.id });
  if (error) throw new HttpError(409, "The employer's application form was found, but this application could not be moved to Form Applications.");
  return Response.json({ outcome: "form", system: route.system, support: route.support, url: route.url });
});
