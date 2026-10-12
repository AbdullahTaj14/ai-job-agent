import { z } from "zod";
import { requireUserApi } from "@/lib/auth/dal";
import type { PreferencesRow, ResumeRow } from "@/lib/db/types";
import { HttpError, api, enforceRateLimit } from "@/lib/http";
import { LlmError, LlmNotConfiguredError, getLlm } from "@/lib/llm";
import { analyzeResume } from "@/lib/resume/analyze";
import { profileCompleteness, profileFacts } from "@/lib/resume/schema";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 300;

/**
 * Step 2 of resume intake: AI extraction, checked against the resume text.
 * The result becomes the working profile, which stays unconfirmed until the
 * user reviews it. An already confirmed profile is never overwritten silently.
 */
export const POST = api(async (request: Request, ctx: RouteContext<"/api/resumes/[id]/analyze">) => {
  const user = await requireUserApi();
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, "Resume not found.");
  await enforceRateLimit("resume_analyze", 10, 3600);

  const body = (await request.json().catch(() => ({}))) as { replaceProfile?: boolean };
  const supabase = await createClient();
  const { data } = await supabase.from("resumes").select("*").eq("id", id).maybeSingle();
  const resume = data as ResumeRow | null;
  if (!resume) throw new HttpError(404, "Resume not found.");

  const { data: prefsData } = await supabase.from("job_preferences").select("llm_provider, llm_model").eq("user_id", user.id).maybeSingle();
  const prefs = prefsData as Pick<PreferencesRow, "llm_provider" | "llm_model"> | null;

  let llm;
  try {
    llm = getLlm("resume", { provider: prefs?.llm_provider, model: prefs?.llm_model });
  } catch (err) {
    if (err instanceof LlmNotConfiguredError) throw new HttpError(503, err.message, "llm_not_configured");
    throw err;
  }

  await supabase.from("resumes").update({ extraction_status: "analyzing", extraction_error: null }).eq("id", id);

  try {
    const needsOcr = !resume.extracted_text || resume.extraction_status === "needs_ocr" || resume.extraction_method === "llm_document";
    let input: Parameters<typeof analyzeResume>[1];
    if (needsOcr) {
      if (resume.mime_type !== "application/pdf") throw new HttpError(422, "No text could be read from this file.");
      // A scan has no text layer, so the document itself is read by the AI provider.
      const file = await supabase.storage.from("resumes").download(resume.storage_path);
      if (file.error || !file.data) throw new HttpError(502, "The stored resume could not be read.");
      input = { document: Buffer.from(await file.data.arrayBuffer()) };
    } else {
      input = { text: resume.extracted_text! };
    }

    const { profile, model, method } = await analyzeResume(llm, input);
    await supabase
      .from("resumes")
      .update({ structured_profile: profile, extraction_status: "analyzed", extraction_method: method, extraction_error: null })
      .eq("id", id);

    const { data: existing } = await supabase.from("candidate_profiles").select("id, confirmed_at, profile_version").eq("user_id", user.id).maybeSingle();
    const facts = profileFacts(profile);
    const row = {
      user_id: user.id,
      source_resume_id: id,
      profile,
      full_name: facts.fullName,
      contact_email: facts.email,
      headline: facts.headline,
      completeness: profileCompleteness(profile),
      confirmed_at: null,
    };
    let profileUpdated = false;
    if (!existing) {
      await supabase.from("candidate_profiles").insert(row);
      profileUpdated = true;
    } else if (!existing.confirmed_at || body.replaceProfile === true) {
      await supabase.from("candidate_profiles").update({ ...row, profile_version: existing.profile_version + 1 }).eq("user_id", user.id);
      profileUpdated = true;
    }

    await supabase.from("audit_logs").insert({
      user_id: user.id,
      action: "resume.analyzed",
      resource_type: "resume",
      resource_id: id,
      metadata: { model, method, profile_updated: profileUpdated, review_flags: profile.review_flags.length },
    });
    return Response.json({ ok: true, profileUpdated, reviewFlags: profile.review_flags.length, method });
  } catch (err) {
    const message =
      err instanceof HttpError ? err.message : err instanceof LlmError ? err.message : "The resume could not be analysed.";
    await supabase.from("resumes").update({ extraction_status: "failed", extraction_error: message.slice(0, 500) }).eq("id", id);
    if (err instanceof HttpError) throw err;
    if (err instanceof LlmNotConfiguredError) throw new HttpError(503, err.message, "llm_not_configured");
    if (err instanceof LlmError) throw new HttpError(502, err.message, "llm_error");
    throw err;
  }
});
