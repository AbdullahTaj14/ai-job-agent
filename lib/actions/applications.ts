"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { MANUAL_STATUSES } from "@/lib/applications/state";
import { getContext } from "@/lib/data";
import { assertSingleRecipient, InvalidEmailError } from "@/lib/email/mime";
import { describeDbError } from "@/lib/http";
import { learnSignals } from "@/lib/matching/score";
import type { ActionResult } from "./settings";

const fail = (error: string): ActionResult => ({ ok: false, error });
const done = (message?: string): ActionResult => {
  refresh();
  return { ok: true, message };
};
const Id = z.uuid();
const Ids = z.array(z.uuid()).min(1).max(500);

// ---------------------------------------------------------------------------
// job flags and feedback
// ---------------------------------------------------------------------------
export async function setJobFlag(matchId: string, flag: "saved" | "excluded" | "applied_elsewhere", value: boolean): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(matchId).success || !["saved", "excluded", "applied_elsewhere"].includes(flag)) return fail("Unknown job.");
  const { error } = await ctx.supabase.from("job_matches").update({ [flag]: Boolean(value) }).eq("id", matchId).eq("user_id", ctx.user.id);
  return error ? fail("Could not update the job.") : done();
}

/**
 * Records relevance feedback and rebuilds the ranking signals from all of it.
 * Feedback changes how jobs are ranked; it never edits the candidate's profile.
 */
export async function setJobFeedback(matchId: string, feedback: "relevant" | "not_relevant" | null): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(matchId).success || ![null, "relevant", "not_relevant"].includes(feedback)) return fail("Unknown job.");
  const { error } = await ctx.supabase.from("job_matches").update({ feedback }).eq("id", matchId).eq("user_id", ctx.user.id);
  if (error) return fail("Could not record your feedback.");

  const { data } = await ctx.supabase.from("job_feed").select("title, company, feedback").not("feedback", "is", null).limit(1000);
  const rows = (data as { title: string; company: string; feedback: "relevant" | "not_relevant" }[] | null) ?? [];
  await ctx.supabase.from("job_preferences").update({ learned_signals: learnSignals(rows) }).eq("user_id", ctx.user.id);
  return done();
}

// ---------------------------------------------------------------------------
// applications
// ---------------------------------------------------------------------------
export type CreateResult = {
  ok: boolean;
  created: number;
  problems: { jobId: string; code: "already_applied" | "unresolved" | "error"; message: string }[];
};

/** Starts applications for the selected jobs. Duplicates are reported per job, never created. */
export async function createApplications(jobIds: string[], method: "email" | "form", allowReapply = false): Promise<CreateResult> {
  const ctx = await getContext();
  const parsed = Ids.safeParse(jobIds);
  if (!parsed.success || !["email", "form"].includes(method)) {
    return { ok: false, created: 0, problems: [{ jobId: "", code: "error", message: "Select at least one job." }] };
  }
  if (!ctx.profile?.confirmed_at) {
    return { ok: false, created: 0, problems: [{ jobId: "", code: "error", message: "Confirm your profile before applying." }] };
  }

  const result: CreateResult = { ok: true, created: 0, problems: [] };
  for (const jobId of [...new Set(parsed.data)]) {
    const { error } = await ctx.supabase.rpc("create_application", { p_job_id: jobId, p_method: method, p_allow_reapply: allowReapply });
    if (!error) {
      result.created++;
      continue;
    }
    const code = error.message.includes("ALREADY_APPLIED") ? "already_applied" : error.message.includes("PRIOR_ATTEMPT_UNRESOLVED") ? "unresolved" : "error";
    result.problems.push({ jobId, code, message: describeDbError(error.message) });
  }
  result.ok = result.problems.length === 0;
  refresh();
  return result;
}

const DraftSchema = z.object({
  recipient: z.string().trim().max(254),
  subject: z.string().trim().max(300).refine((s) => !/[\r\n]/.test(s), "The subject must be a single line."),
  body: z.string().max(20_000),
  attachmentResumeId: z.uuid().nullable(),
});

export async function saveEmailDraft(applicationId: string, input: z.input<typeof DraftSchema>): Promise<ActionResult> {
  const ctx = await getContext();
  const parsed = DraftSchema.safeParse(input);
  if (!Id.safeParse(applicationId).success || !parsed.success) return fail(parsed.success ? "Unknown application." : parsed.error.issues[0].message);
  if (parsed.data.recipient) {
    try {
      assertSingleRecipient(parsed.data.recipient);
    } catch (err) {
      return fail(err instanceof InvalidEmailError ? err.message : "Invalid recipient.");
    }
  }
  if (parsed.data.attachmentResumeId) {
    const { data: resume } = await ctx.supabase.from("resumes").select("id").eq("id", parsed.data.attachmentResumeId).maybeSingle();
    if (!resume) return fail("Choose one of your own resumes to attach.");
  }

  // Editing a draft sends it back to review: approval always refers to the exact text that will be sent.
  await ctx.supabase.rpc("return_application_to_review", { p_application_id: applicationId });
  const { error, count } = await ctx.supabase
    .from("application_emails")
    .update(
      {
        recipient: parsed.data.recipient,
        subject: parsed.data.subject,
        body: parsed.data.body.replace(/\r\n?/g, "\n"),
        attachment_resume_id: parsed.data.attachmentResumeId,
        edited_by_user: true,
      },
      { count: "exact" },
    )
    .eq("application_id", applicationId)
    .eq("user_id", ctx.user.id);
  if (error) return fail("Could not save the draft.");
  if (!count) return fail("This email can no longer be edited because it is queued or has been sent.");
  if (parsed.data.attachmentResumeId) {
    await ctx.supabase.from("application_records").update({ resume_id: parsed.data.attachmentResumeId }).eq("id", applicationId).eq("user_id", ctx.user.id);
  }
  return done("Draft saved.");
}

export async function markReady(applicationIds: string[], acknowledgeUnverified = false): Promise<ActionResult & { failures?: { id: string; error: string }[] }> {
  const ctx = await getContext();
  const parsed = Ids.safeParse(applicationIds);
  if (!parsed.success) return fail("Select at least one application.");
  const failures: { id: string; error: string }[] = [];
  for (const id of parsed.data) {
    const { error } = await ctx.supabase.rpc("mark_application_ready", { p_application_id: id, p_ack_unverified: acknowledgeUnverified });
    if (error) failures.push({ id, error: describeDbError(error.message) });
  }
  refresh();
  if (failures.length === parsed.data.length) return { ok: false, error: failures[0].error, failures };
  return { ok: true, message: failures.length ? `${parsed.data.length - failures.length} marked ready, ${failures.length} still need changes.` : "Marked ready.", failures };
}

export async function returnToReview(applicationId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(applicationId).success) return fail("Unknown application.");
  const { error } = await ctx.supabase.rpc("return_application_to_review", { p_application_id: applicationId });
  return error ? fail(describeDbError(error.message)) : done();
}

export async function setApplicationStatus(applicationId: string, status: string, note?: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(applicationId).success || !(MANUAL_STATUSES as readonly string[]).includes(status)) return fail("That status cannot be set by hand.");
  const { error } = await ctx.supabase.rpc("set_application_status", { p_application_id: applicationId, p_status: status, p_note: note?.slice(0, 2000) ?? null });
  return error ? fail(describeDbError(error.message)) : done("Status updated.");
}

/** Takes an application out of Trash, back to review. Only possible if nothing was ever sent for it. */
export async function restoreApplication(applicationId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(applicationId).success) return fail("Unknown application.");
  const { data, error } = await ctx.supabase.rpc("restore_application", { p_application_id: applicationId });
  if (error) return fail(describeDbError(error.message));
  const method = (data as { method?: string } | null)?.method;
  return done(`Restored. It is back under ${method === "form" ? "Form" : "Email"} Applications.`);
}

/** The user tells us what actually happened to an attempt whose result was unknown. */
export async function resolveUnconfirmed(applicationId: string, resolution: "confirmed" | "not_submitted"): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(applicationId).success || !["confirmed", "not_submitted"].includes(resolution)) return fail("Unknown application.");
  const { error } = await ctx.supabase.rpc("resolve_unconfirmed", { p_application_id: applicationId, p_resolution: resolution });
  return error ? fail(describeDbError(error.message)) : done(resolution === "confirmed" ? "Recorded as applied." : "Recorded as not submitted. You can retry it.");
}

export async function saveApplicationDetails(applicationId: string, input: { coverLetter?: string | null; notes?: string | null; resumeId?: string | null }): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(applicationId).success) return fail("Unknown application.");
  const patch: Record<string, unknown> = {};
  if (input.coverLetter !== undefined) patch.cover_letter = input.coverLetter ? input.coverLetter.slice(0, 12_000) : null;
  if (input.notes !== undefined) patch.notes = input.notes ? input.notes.slice(0, 4000) : null;
  if (input.resumeId !== undefined) {
    if (input.resumeId && !Id.safeParse(input.resumeId).success) return fail("Unknown resume.");
    patch.resume_id = input.resumeId;
  }
  if (Object.keys(patch).length === 0) return done();
  const { error } = await ctx.supabase.from("application_records").update(patch).eq("id", applicationId).eq("user_id", ctx.user.id);
  return error ? fail("Could not save.") : done("Saved.");
}

// ---------------------------------------------------------------------------
// batches
// ---------------------------------------------------------------------------
export async function createBatch(type: "email" | "form" | "form_preflight", applicationIds: string[]): Promise<ActionResult & { batchId?: string }> {
  const ctx = await getContext();
  const parsed = Ids.safeParse(applicationIds);
  if (!parsed.success || !["email", "form", "form_preflight"].includes(type)) return fail("Select at least one application.");
  if (ctx.prefs.emergency_stop) return fail("Emergency stop is on. Turn it off in Settings before creating a batch.");
  const { data, error } = await ctx.supabase.rpc("create_batch", { p_type: type, p_application_ids: parsed.data });
  if (error) return fail(describeDbError(error.message));
  refresh();
  return { ok: true, batchId: data as string, message: type === "form_preflight" ? "Form check queued." : "Batch created. Review it, then approve." };
}

async function batchRpc(name: string, batchId: string, okMessage: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(batchId).success) return fail("Unknown batch.");
  const { error } = await ctx.supabase.rpc(name, { p_batch_id: batchId });
  return error ? fail(describeDbError(error.message)) : done(okMessage);
}

export async function approveBatch(batchId: string): Promise<ActionResult> {
  return batchRpc("approve_batch", batchId, "Batch approved. Nothing is sent until you start it.");
}

export async function cancelBatch(batchId: string): Promise<ActionResult> {
  return batchRpc("cancel_batch", batchId, "Batch cancelled. Anything already in progress will finish and record its result.");
}

/** The one explicit action that lets the worker begin dispatching an approved batch. */
export async function startBatch(batchId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(batchId).success) return fail("Unknown batch.");
  if (ctx.prefs.emergency_stop) return fail("Emergency stop is on. Turn it off in Settings first.");
  const { data: batch } = await ctx.supabase.from("automation_batches").select("batch_type").eq("id", batchId).maybeSingle();
  if ((batch as { batch_type: string } | null)?.batch_type === "email") {
    const { data: conn } = await ctx.supabase.from("integration_connections").select("status").eq("provider", "gmail").maybeSingle();
    if ((conn as { status: string } | null)?.status !== "connected") return fail("Connect Gmail in Settings before sending.");
  }
  const { error } = await ctx.supabase.rpc("start_batch", { p_batch_id: batchId });
  if (error) return fail(describeDbError(error.message));
  return done(ctx.prefs.automation_paused ? "Batch started, but automation is paused. Resume it to begin." : "Batch started.");
}

async function itemRpc(name: string, itemId: string, okMessage: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(itemId).success) return fail("Unknown item.");
  const { error } = await ctx.supabase.rpc(name, { p_item_id: itemId });
  return error ? fail(describeDbError(error.message)) : done(okMessage);
}

export async function excludeBatchItem(itemId: string): Promise<ActionResult> {
  return itemRpc("exclude_batch_item", itemId, "Removed from the batch.");
}

export async function retryBatchItem(itemId: string): Promise<ActionResult> {
  return itemRpc("retry_batch_item", itemId, "Queued to retry.");
}
