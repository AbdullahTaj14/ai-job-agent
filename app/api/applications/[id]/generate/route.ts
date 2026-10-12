import { z } from "zod";
import { requireUserApi } from "@/lib/auth/dal";
import type { ApplicationRow, JobRow, PreferencesRow, ProfileRow } from "@/lib/db/types";
import { generateApplicationEmail, generateCoverLetter, templateApplicationEmail } from "@/lib/email/generate";
import { HttpError, api, enforceRateLimit, readJson } from "@/lib/http";
import { LlmError, LlmNotConfiguredError, getLlm } from "@/lib/llm";
import { CandidateProfileSchema } from "@/lib/resume/schema";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 120;

const Body = z.object({ kind: z.enum(["email", "cover_letter"]) });

/**
 * Writes a draft for one application from the verified profile and the job
 * posting. It only ever produces a draft: the application goes back to
 * "needs review", and nothing is sent until the user approves a batch.
 */
export const POST = api(async (request: Request, ctx: RouteContext<"/api/applications/[id]/generate">) => {
  const user = await requireUserApi();
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, "Application not found.");
  const { kind } = await readJson(request, Body);
  await enforceRateLimit("generate", 300, 3600);

  const supabase = await createClient();
  const { data: appData } = await supabase.from("application_records").select("*").eq("id", id).maybeSingle();
  const application = appData as ApplicationRow | null;
  if (!application) throw new HttpError(404, "Application not found.");
  if (!["needs_review", "ready_to_apply", "failed", "needs_attention"].includes(application.status)) {
    throw new HttpError(409, "This application is already in progress or has been sent, so its draft cannot be changed.");
  }
  if (kind === "email" && application.method !== "email") throw new HttpError(400, "This is not an email application.");

  const [{ data: jobData }, { data: profileData }, { data: prefsData }] = await Promise.all([
    supabase.from("jobs").select("title, company, location_text, description_text").eq("id", application.job_id).maybeSingle(),
    supabase.from("candidate_profiles").select("profile, confirmed_at").eq("user_id", user.id).maybeSingle(),
    supabase.from("job_preferences").select("llm_provider, llm_model").eq("user_id", user.id).maybeSingle(),
  ]);
  const job = jobData as Pick<JobRow, "title" | "company" | "location_text" | "description_text"> | null;
  const profileRow = profileData as Pick<ProfileRow, "profile" | "confirmed_at"> | null;
  const prefs = prefsData as Pick<PreferencesRow, "llm_provider" | "llm_model"> | null;
  if (!job) throw new HttpError(404, "The job for this application is no longer available.");
  if (!profileRow?.confirmed_at) throw new HttpError(409, "Confirm your profile before generating drafts.");
  const profile = CandidateProfileSchema.parse(profileRow.profile);

  // An email can always be drafted: without a working AI provider it falls back
  // to a template built from the profile. A cover letter has no such fallback.
  let llm: ReturnType<typeof getLlm> | null = null;
  let aiProblem: string | null = null;
  try {
    llm = getLlm(kind === "email" ? "email" : "cover_letter", { provider: prefs?.llm_provider, model: prefs?.llm_model });
  } catch (err) {
    if (!(err instanceof LlmNotConfiguredError)) throw err;
    if (kind !== "email") throw new HttpError(503, err.message, "llm_not_configured");
    aiProblem = "No AI provider is configured.";
  }
  const draftJob = { title: job.title, company: job.company, locationText: job.location_text, descriptionText: job.description_text };

  try {
    // A fresh draft always needs a fresh look, so approval never carries over.
    await supabase.rpc("return_application_to_review", { p_application_id: id });

    if (kind === "email") {
      let draft: { subject: string; body: string; warnings: string[] } | null = null;
      if (llm) {
        try {
          draft = await generateApplicationEmail(llm, profile, draftJob, prefs?.llm_model ?? undefined);
        } catch (err) {
          if (!(err instanceof LlmError)) throw err;
          aiProblem = err.message;
        }
      }
      const source = draft ? "ai" : "template";
      draft ??= templateApplicationEmail(profile, draftJob);
      const { error, count } = await supabase
        .from("application_emails")
        .update({ subject: draft.subject, body: draft.body, edited_by_user: false }, { count: "exact" })
        .eq("application_id", id);
      if (error || !count) throw new HttpError(409, "The email can no longer be edited.");
      return Response.json({
        subject: draft.subject,
        body: draft.body,
        warnings: draft.warnings,
        source,
        notice: source === "template" ? `This is a standard draft built from your profile, because the AI could not write one. ${aiProblem ?? ""}`.trim() : undefined,
      });
    }

    if (!llm) throw new HttpError(503, "No AI provider is configured.", "llm_not_configured");
    const letter = await generateCoverLetter(llm, profile, draftJob, prefs?.llm_model ?? undefined);
    const { error } = await supabase.from("application_records").update({ cover_letter: letter.coverLetter }).eq("id", id);
    if (error) throw new HttpError(500, "The cover letter could not be saved.");
    return Response.json({ coverLetter: letter.coverLetter, warnings: letter.warnings });
  } catch (err) {
    if (err instanceof LlmNotConfiguredError) throw new HttpError(503, err.message, "llm_not_configured");
    if (err instanceof LlmError) throw new HttpError(502, err.message, "llm_error");
    throw err;
  }
});
