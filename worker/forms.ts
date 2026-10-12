import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Browser } from "playwright";
import type { AnswerRow, ApplicationRow, BatchItemRow, BatchRow, FormRunRow, JobRow, PreferencesRow, ProfileRow, ResumeRow } from "@/lib/db/types";
import { formOutcome, staleFormOutcome, type FormOutcome } from "@/lib/forms/outcome";
import { runForm } from "@/lib/forms/runner";
import type { HttpClient } from "@/lib/jobs/http";
import { log } from "@/lib/log";
import { CandidateProfileSchema, profileFacts } from "@/lib/resume/schema";

async function record(db: SupabaseClient, itemId: string, outcome: FormOutcome, evidence?: Record<string, unknown>): Promise<void> {
  const { error } = await db.rpc("worker_record_outcome", {
    p_item_id: itemId,
    p_item_status: outcome.itemStatus,
    p_application_status: outcome.applicationStatus ?? null,
    p_email_status: null,
    p_error: outcome.error ?? null,
    p_retry_at: outcome.retryAt?.toISOString() ?? null,
    p_confirmation_status: outcome.confirmationStatus ?? null,
    p_confirmation_evidence: evidence ?? null,
    p_attention_reason: outcome.error ?? null,
  });
  if (error) throw new Error(`worker_record_outcome: ${error.message}`);
}

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 100) || "resume.pdf";

export type FormDeps = { db: SupabaseClient; getBrowser: () => Promise<Browser>; http: HttpClient };

/** Runs one claimed form item (a preflight check or an approved submission). */
export async function handleFormItem(deps: FormDeps, item: BatchItemRow, mode: "preflight" | "submit"): Promise<void> {
  const { db } = deps;
  const [{ data: app }, { data: prefs }, { data: profileRow }, { data: answers }] = await Promise.all([
    db.from("application_records").select("*").eq("id", item.application_id).maybeSingle(),
    db.from("job_preferences").select("*").eq("user_id", item.user_id).maybeSingle(),
    db.from("candidate_profiles").select("*").eq("user_id", item.user_id).maybeSingle(),
    db.from("approved_answers").select("question_key, answer").eq("user_id", item.user_id),
  ]);
  const application = app as ApplicationRow | null;
  const preferences = prefs as PreferencesRow | null;
  const profile = profileRow as ProfileRow | null;
  if (!application || !preferences || !profile?.confirmed_at) {
    await record(db, item.id, { itemStatus: "failed", applicationStatus: mode === "submit" ? "failed" : undefined, error: "Application data or a confirmed profile is missing." });
    return;
  }
  const { data: jobData } = await db.from("jobs").select("*").eq("id", application.job_id).maybeSingle();
  const job = jobData as JobRow | null;
  if (!job?.application_url) {
    await record(db, item.id, { itemStatus: "failed", applicationStatus: mode === "submit" ? "failed" : undefined, error: "This job has no application form address." });
    return;
  }

  const { data: runRow, error: runError } = await db
    .from("application_form_runs")
    .insert({ application_id: application.id, user_id: item.user_id, provider: job.ats_provider, mode, run_status: "running", phase: "started" })
    .select("id")
    .single();
  if (runError || !runRow) throw new Error(`Could not create the form run record: ${runError?.message}`);
  const runId = (runRow as { id: string }).id;

  let tempDir: string | null = null;
  try {
    let resumePath: string | null = null;
    if (application.resume_id) {
      const { data: resume } = await db
        .from("resumes")
        .select("storage_path, original_filename")
        .eq("id", application.resume_id)
        .eq("user_id", item.user_id)
        .maybeSingle();
      const r = resume as Pick<ResumeRow, "storage_path" | "original_filename"> | null;
      if (r) {
        const { data: file } = await db.storage.from("resumes").download(r.storage_path);
        if (file) {
          tempDir = await mkdtemp(path.join(tmpdir(), "job-agent-"));
          resumePath = path.join(tempDir, safeName(r.original_filename));
          await writeFile(resumePath, Buffer.from(await file.arrayBuffer()));
        }
      }
    }

    const result = await runForm(
      {
        url: job.application_url,
        mode,
        facts: profileFacts(CandidateProfileSchema.parse(profile.profile)),
        answers: ((answers as Pick<AnswerRow, "question_key" | "answer">[] | null) ?? []).map((a) => ({ questionKey: a.question_key, answer: a.answer })),
        coverLetter: application.cover_letter,
        hasResume: resumePath !== null,
        resumePath,
        strictCaptcha: preferences.strict_captcha_mode,
      },
      {
        browser: await deps.getBrowser(),
        robotsAllowed: (url) => deps.http.isAllowedByRobots(url),
        // Awaited by the runner, so "submit_clicked" is on disk before the click.
        onPhase: async (phase) => {
          const { error } = await db.from("application_form_runs").update({ phase }).eq("id", runId);
          if (error && phase === "submit_clicked") throw new Error("Could not record that submit is about to be pressed; stopping before the click.");
        },
      },
    );

    let screenshotPath: string | null = null;
    if (result.screenshot) {
      const objectPath = `${item.user_id}/${runId}.png`;
      const upload = await db.storage.from("evidence").upload(objectPath, result.screenshot, { contentType: "image/png", upsert: true });
      if (!upload.error) screenshotPath = objectPath;
    }
    const evidence = {
      ...result.evidence,
      screenshot_path: screenshotPath,
      form_run_id: runId,
      verified_by: result.status === "submitted" ? "confirmation shown by the site" : null,
    };

    await db
      .from("application_form_runs")
      .update({
        run_status: result.status,
        phase: "done",
        field_mapping: result.mapping,
        missing_fields: result.missing,
        validation_errors: result.validationErrors,
        blockers: result.blockers,
        submission_reference: result.evidence.reference ?? null,
        confirmation_evidence: evidence,
        completed_at: new Date().toISOString(),
      })
      .eq("id", runId);

    if (result.listingClosed) {
      await db.from("jobs").update({ status: "closed", closed_reason: "The application page reports the listing as closed", last_verified_at: new Date().toISOString() }).eq("id", job.id);
    }

    const outcome = formOutcome(result, mode, { count: item.attempt_count, max: preferences.max_retry_attempts });
    await record(db, item.id, outcome, mode === "submit" && (result.status === "submitted" || result.status === "unconfirmed") ? evidence : undefined);
    log.info("form.item_processed", { item: item.id, mode, status: result.status, steps: result.steps });
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Settles form items whose worker died mid-run, based on the last phase written to disk. */
export async function recoverStaleFormItems(db: SupabaseClient, staleAfterMs: number): Promise<void> {
  const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
  const { data } = await db.from("automation_batch_items").select("*").eq("status", "processing").lt("locked_at", cutoff).limit(25);
  for (const item of (data as BatchItemRow[] | null) ?? []) {
    try {
      const { data: batch } = await db.from("automation_batches").select("batch_type").eq("id", item.batch_id).single();
      const type = (batch as Pick<BatchRow, "batch_type"> | null)?.batch_type;
      if (type !== "form" && type !== "form_preflight") continue;
      const mode = type === "form" ? "submit" : "preflight";
      const { data: runs } = await db
        .from("application_form_runs")
        .select("id, run_status, phase")
        .eq("application_id", item.application_id)
        .eq("mode", mode)
        .order("started_at", { ascending: false })
        .limit(1);
      const run = (runs as Pick<FormRunRow, "id" | "run_status" | "phase">[] | null)?.[0] ?? null;
      const outcome = staleFormOutcome(run, mode);
      if (run && run.run_status === "running") {
        await db
          .from("application_form_runs")
          .update({ run_status: outcome.applicationStatus === "submission_unconfirmed" ? "unconfirmed" : "failed", completed_at: new Date().toISOString(), blockers: ["The worker stopped during this run."] })
          .eq("id", run.id);
      }
      await record(db, item.id, outcome);
      log.warn("form.stale_item_recovered", { item: item.id, outcome: outcome.itemStatus });
    } catch (err) {
      log.error("form.stale_recovery_failed", { item: item.id, error: err as Error });
    }
  }
}
