"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getContext } from "@/lib/data";
import type { ResumeRow } from "@/lib/db/types";
import { disconnectGmail } from "@/lib/email/oauth";
import { DATE_PRESETS, isValidTimeZone } from "@/lib/jobs/dates";
import { GLOBAL_PROVIDERS, getAdapter, parseSourceInput } from "@/lib/jobs/sources";
import { SOURCE_PROVIDERS, type SourceProvider } from "@/lib/jobs/types";
import { isCountryCode } from "@/lib/locations/data";
import { questionKey } from "@/lib/forms/fields";
import { applyUserEdits } from "@/lib/resume/analyze";
import { CandidateProfileSchema, profileCompleteness, profileFacts } from "@/lib/resume/schema";
import { createAdminClient } from "@/lib/supabase/admin";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };
const fail = (error: string): ActionResult => ({ ok: false, error });
const done = (message?: string): ActionResult => {
  refresh();
  return { ok: true, message };
};

const Id = z.uuid();
const tags = (max: number, len = 80) =>
  z
    .array(z.string().trim().min(1).max(len))
    .max(max)
    .transform((items) => [...new Set(items)]);

async function audit(action: string, resourceType: string, resourceId: string | null, metadata: Record<string, unknown> = {}) {
  const ctx = await getContext();
  await ctx.supabase.from("audit_logs").insert({ user_id: ctx.user.id, action, resource_type: resourceType, resource_id: resourceId, metadata });
}

// ---------------------------------------------------------------------------
// profile
// ---------------------------------------------------------------------------
export async function saveProfile(input: unknown, confirm: boolean): Promise<ActionResult> {
  const ctx = await getContext();
  if (!ctx.profile) return fail("Upload and analyse a resume first.");
  const parsed = CandidateProfileSchema.safeParse(input);
  if (!parsed.success) return fail("The profile contains invalid data and was not saved.");

  const previous = CandidateProfileSchema.parse(ctx.profile.profile);
  const next = applyUserEdits(previous, parsed.data);
  const facts = profileFacts(next);
  if (confirm && (!facts.fullName || !facts.email)) {
    return fail("Add your full name and email address before confirming. They are needed on every application.");
  }
  const changed = JSON.stringify(next) !== JSON.stringify(previous);

  const { error } = await ctx.supabase
    .from("candidate_profiles")
    .update({
      profile: next,
      full_name: facts.fullName,
      contact_email: facts.email,
      headline: facts.headline,
      completeness: profileCompleteness(next),
      profile_version: ctx.profile.profile_version + (changed ? 1 : 0),
      ...(confirm ? { confirmed_at: new Date().toISOString() } : {}),
    })
    .eq("user_id", ctx.user.id);
  if (error) return fail("Could not save the profile.");

  if (confirm && ctx.prefs.preferred_roles.length === 0) {
    // Start the search with the role titles the resume actually supports.
    const roles = [facts.headline, ...next.search.alternative_titles.map((t) => t.title)].filter((t): t is string => Boolean(t)).slice(0, 6);
    if (roles.length) await ctx.supabase.from("job_preferences").update({ preferred_roles: [...new Set(roles)] }).eq("user_id", ctx.user.id);
  }
  await audit(confirm ? "profile.confirmed" : "profile.updated", "candidate_profile", ctx.profile.id);
  // First confirmation continues the setup flow; later edits stay on the page.
  if (confirm && !ctx.profile.confirmed_at) redirect("/onboarding");
  return done(confirm ? "Profile saved and confirmed." : "Profile saved.");
}

export async function setDefaultResume(resumeId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(resumeId).success) return fail("Unknown resume.");
  // Clear first: only one default may exist at a time (enforced by a unique index).
  await ctx.supabase.from("resumes").update({ is_default: false }).eq("user_id", ctx.user.id).eq("is_default", true);
  const { error, count } = await ctx.supabase.from("resumes").update({ is_default: true }, { count: "exact" }).eq("id", resumeId).eq("user_id", ctx.user.id);
  if (error || !count) return fail("Could not set the default resume.");
  await ctx.supabase.from("job_preferences").update({ default_resume_id: resumeId }).eq("user_id", ctx.user.id);
  return done("Default resume updated.");
}

export async function deleteResume(resumeId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(resumeId).success) return fail("Unknown resume.");
  const { data } = await ctx.supabase.from("resumes").select("id, storage_path, is_default").eq("id", resumeId).eq("user_id", ctx.user.id).maybeSingle();
  const resume = data as Pick<ResumeRow, "id" | "storage_path" | "is_default"> | null;
  if (!resume) return fail("Unknown resume.");

  const { count } = await ctx.supabase
    .from("application_records")
    .select("id", { count: "exact", head: true })
    .eq("resume_id", resumeId)
    .in("status", ["ready_to_apply", "queued", "sending", "submitting"]);
  if (count) return fail("This resume is attached to applications that are approved or in progress. Finish or cancel those first.");

  await ctx.supabase.storage.from("resumes").remove([resume.storage_path]);
  const { error } = await ctx.supabase.from("resumes").delete().eq("id", resumeId).eq("user_id", ctx.user.id);
  if (error) return fail("Could not delete the resume.");
  await audit("resume.deleted", "resume", resumeId);
  return done("Resume deleted.");
}

// ---------------------------------------------------------------------------
// preferences
// ---------------------------------------------------------------------------
const TargetsSchema = z.object({
  countries: z.array(z.string().refine(isCountryCode, "Unknown country")).max(120),
  cities: z
    .array(z.object({ name: z.string().trim().min(1).max(80), country: z.string().refine(isCountryCode), custom: z.boolean().optional() }))
    .max(200),
  preferredRoles: tags(20),
  excludedRoles: tags(30),
  keywords: tags(30),
  excludedKeywords: tags(30),
  seniority: z.array(z.enum(["intern", "junior", "mid", "senior", "lead", "executive"])),
  workModes: z.array(z.enum(["remote", "hybrid", "onsite"])),
  employmentTypes: z.array(z.enum(["full_time", "part_time", "contract", "internship"])),
  remoteOnly: z.boolean(),
  remoteWorldwide: z.boolean(),
  openToRelocation: z.boolean(),
  workAuthorization: z.record(z.string().refine(isCountryCode), z.enum(["authorized", "needs_sponsorship", "unsure"])),
  salaryMin: z.number().nonnegative().max(100_000_000).nullable(),
  salaryCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable(),
  minMatchScore: z.number().int().min(0).max(100),
  datePreset: z.enum(DATE_PRESETS.map((p) => p.value) as [string, ...string[]]),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  includeUnknownDates: z.boolean(),
});
export type TargetsInput = z.input<typeof TargetsSchema>;

export async function saveTargets(input: TargetsInput): Promise<ActionResult> {
  const ctx = await getContext();
  const parsed = TargetsSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid preferences.");
  const t = parsed.data;
  const cities = t.cities.filter((c) => t.countries.includes(c.country));
  const { error } = await ctx.supabase
    .from("job_preferences")
    .update({
      target_countries: [...new Set(t.countries)],
      target_cities: cities,
      preferred_roles: t.preferredRoles,
      excluded_roles: t.excludedRoles,
      keywords: t.keywords,
      excluded_keywords: t.excludedKeywords,
      seniority: t.seniority,
      work_modes: t.workModes,
      employment_types: t.employmentTypes,
      remote_only: t.remoteOnly,
      remote_worldwide: t.remoteWorldwide,
      open_to_relocation: t.openToRelocation,
      work_authorization: t.workAuthorization,
      salary_min: t.salaryMin,
      salary_currency: t.salaryCurrency,
      min_match_score: t.minMatchScore,
      date_filter: { preset: t.datePreset, from: t.dateFrom, to: t.dateTo, includeUnknown: t.includeUnknownDates },
    })
    .eq("user_id", ctx.user.id);
  if (error) return fail("Could not save your preferences.");

  // New preferences should produce results without a second step.
  if (ctx.profile?.confirmed_at && !ctx.prefs.emergency_stop) {
    const { data: allowed } = await ctx.supabase.rpc("check_rate_limit", { p_bucket: "discovery", p_max: 12, p_window_seconds: 3600 });
    if (allowed === true && !(await ctx.supabase.rpc("enqueue_discovery")).error) {
      return done("Preferences saved. Searching for jobs now; results appear in Job Search.");
    }
  }
  return done("Preferences saved.");
}

const limit = z.number().int().min(0).max(10_000).nullable();
const AutomationSchema = z.object({
  timezone: z.string().refine(isValidTimeZone, "Unknown timezone"),
  dailyEmailLimit: limit,
  dailyFormLimit: limit,
  dailyCombinedLimit: limit,
  sendingHoursStart: z.number().int().min(0).max(23).nullable(),
  sendingHoursEnd: z.number().int().min(0).max(23).nullable(),
  minActionDelaySeconds: z.number().int().min(5).max(3600),
  maxBrowserSessions: z.number().int().min(1).max(4),
  maxRetryAttempts: z.number().int().min(1).max(10),
  strictCaptchaMode: z.boolean(),
  discoveryFrequency: z.enum(["manual", "hourly", "every_6h", "daily"]),
  llmModel: z.string().trim().max(80).regex(/^[A-Za-z0-9._:@/-]*$/, "Invalid model name"),
  llmMatchTopN: z.number().int().min(0).max(100),
});
export type AutomationInput = z.input<typeof AutomationSchema>;

export async function saveAutomation(input: AutomationInput): Promise<ActionResult> {
  const ctx = await getContext();
  const parsed = AutomationSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid settings.");
  const a = parsed.data;
  const { error } = await ctx.supabase
    .from("job_preferences")
    .update({
      timezone: a.timezone,
      daily_email_limit: a.dailyEmailLimit,
      daily_form_limit: a.dailyFormLimit,
      daily_combined_limit: a.dailyCombinedLimit,
      sending_hours_start: a.sendingHoursStart,
      sending_hours_end: a.sendingHoursEnd,
      min_action_delay_seconds: a.minActionDelaySeconds,
      max_browser_sessions: a.maxBrowserSessions,
      max_retry_attempts: a.maxRetryAttempts,
      strict_captcha_mode: a.strictCaptchaMode,
      discovery_frequency: a.discoveryFrequency,
      llm_model: a.llmModel || null,
      llm_match_top_n: a.llmMatchTopN,
    })
    .eq("user_id", ctx.user.id);
  if (error) return fail("Could not save the automation settings.");
  await audit("settings.automation_updated", "job_preferences", ctx.user.id);
  return done("Automation settings saved.");
}

/** Pause, resume, or stop everything. Enforced by the queue on the server, not by this UI. */
export async function setAutomationState(state: "pause" | "resume" | "emergency_stop" | "clear_stop"): Promise<ActionResult> {
  const ctx = await getContext();
  const patch =
    state === "pause"
      ? { automation_paused: true }
      : state === "resume"
        ? { automation_paused: false }
        : state === "emergency_stop"
          ? { emergency_stop: true, automation_paused: true }
          : state === "clear_stop"
            ? { emergency_stop: false }
            : null;
  if (!patch) return fail("Unknown action.");
  const { error } = await ctx.supabase.from("job_preferences").update(patch).eq("user_id", ctx.user.id);
  if (error) return fail("Could not change the automation state.");
  await audit(`automation.${state}`, "job_preferences", ctx.user.id);
  return done(
    state === "emergency_stop"
      ? "Emergency stop is on. Nothing new will be sent or submitted. Anything already in flight will record its real result."
      : undefined,
  );
}

// ---------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------
export async function addSource(input: string, hint: string | null, displayName: string | null): Promise<ActionResult> {
  const ctx = await getContext();
  const providerHint = SOURCE_PROVIDERS.includes(hint as SourceProvider) ? (hint as SourceProvider) : undefined;
  const parsed = parseSourceInput(String(input ?? ""), providerHint);
  if ("error" in parsed) return fail(parsed.error);
  const adapter = getAdapter(parsed.provider);
  if (!adapter) return fail("Unknown source type.");
  const config = adapter.configSchema.safeParse(parsed.config);
  if (!config.success) return fail(config.error.issues[0]?.message ?? "That source is not valid.");

  const { count } = await ctx.supabase.from("job_sources").select("id", { count: "exact", head: true });
  if ((count ?? 0) >= 100) return fail("You have reached the limit of 100 sources.");

  const { error } = await ctx.supabase.from("job_sources").insert({
    user_id: ctx.user.id,
    provider: parsed.provider,
    config_key: adapter.configKey(config.data),
    config: config.data,
    display_name: displayName?.trim().slice(0, 80) || null,
  });
  if (error) return fail(error.code === "23505" ? "You have already added this source." : "Could not add the source.");
  return done("Source added. It will be read on the next search.");
}

export async function setGlobalSource(provider: string, active: boolean): Promise<ActionResult> {
  const ctx = await getContext();
  if (!GLOBAL_PROVIDERS.includes(provider as SourceProvider)) return fail("Unknown source.");
  const { data: existing } = await ctx.supabase.from("job_sources").select("id").eq("provider", provider).eq("config_key", "").maybeSingle();
  const result = existing
    ? await ctx.supabase.from("job_sources").update({ active }).eq("id", (existing as { id: string }).id)
    : await ctx.supabase.from("job_sources").insert({ user_id: ctx.user.id, provider, config_key: "", config: {}, active });
  if (result.error) return fail("Could not update the source.");
  return done();
}

export async function setSourceActive(sourceId: string, active: boolean): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(sourceId).success) return fail("Unknown source.");
  const { error } = await ctx.supabase.from("job_sources").update({ active }).eq("id", sourceId).eq("user_id", ctx.user.id);
  return error ? fail("Could not update the source.") : done();
}

/** Removes the source configuration only. Jobs already discovered are kept. */
export async function removeSource(sourceId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(sourceId).success) return fail("Unknown source.");
  const { error } = await ctx.supabase.from("job_sources").delete().eq("id", sourceId).eq("user_id", ctx.user.id);
  return error ? fail("Could not remove the source.") : done("Source removed. Jobs it already found are kept.");
}

export async function startDiscovery(): Promise<ActionResult> {
  const ctx = await getContext();
  if (!ctx.profile?.confirmed_at) return fail("Confirm your profile before searching.");
  if (ctx.prefs.emergency_stop) return fail("Emergency stop is on. Turn it off in Settings first.");
  const { count } = await ctx.supabase.from("job_sources").select("id", { count: "exact", head: true }).eq("active", true);
  if (!count) return fail("Enable at least one job source in Settings first.");
  const { data: allowed } = await ctx.supabase.rpc("check_rate_limit", { p_bucket: "discovery", p_max: 12, p_window_seconds: 3600 });
  if (allowed !== true) return fail("You have started many searches in the last hour. Please wait a little before the next one.");
  const { error } = await ctx.supabase.rpc("enqueue_discovery");
  if (error) return fail("Could not start the search.");
  return done("Search queued. It runs in the background worker.");
}

// ---------------------------------------------------------------------------
// answer bank
// ---------------------------------------------------------------------------
const AnswerSchema = z.object({
  question: z.string().trim().min(2).max(300),
  /** A general key such as "salary", or empty to key the answer by the question's exact wording. */
  generalKey: z.enum(["", "salary", "notice_period", "availability", "relocation", "referral_source", "address", "postal_code", "city", "region"]),
  answer: z.string().trim().min(1).max(4000),
  sensitive: z.boolean(),
});

export async function saveAnswer(input: z.input<typeof AnswerSchema>): Promise<ActionResult> {
  const ctx = await getContext();
  const parsed = AnswerSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid answer.");
  const key = parsed.data.generalKey || questionKey(parsed.data.question);
  if (!key) return fail("Enter the question as it appears on the form.");
  const { error } = await ctx.supabase.from("approved_answers").upsert(
    {
      user_id: ctx.user.id,
      question_key: key,
      question_text: parsed.data.question,
      answer: parsed.data.answer,
      sensitive: parsed.data.sensitive,
      verification_status: "user_approved",
    },
    { onConflict: "user_id,question_key" },
  );
  if (error) return fail("Could not save the answer.");
  // The answer itself is not logged, only that one was approved.
  await audit("answer.approved", "approved_answer", key, { sensitive: parsed.data.sensitive });
  return done("Answer saved.");
}

export async function deleteAnswer(answerId: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (!Id.safeParse(answerId).success) return fail("Unknown answer.");
  const { error } = await ctx.supabase.from("approved_answers").delete().eq("id", answerId).eq("user_id", ctx.user.id);
  return error ? fail("Could not delete the answer.") : done("Answer deleted.");
}

// ---------------------------------------------------------------------------
// integrations and privacy
// ---------------------------------------------------------------------------
export async function disconnectGmailAction(): Promise<ActionResult> {
  const ctx = await getContext();
  const { count } = await ctx.supabase
    .from("application_records")
    .select("id", { count: "exact", head: true })
    .eq("method", "email")
    .in("status", ["queued", "sending"]);
  if (count) return fail("Emails are queued or sending. Cancel the batch or wait for it to finish before disconnecting.");
  await disconnectGmail(createAdminClient(), ctx.user.id);
  await audit("gmail.disconnected", "integration", "gmail");
  return done("Gmail disconnected and access revoked.");
}

/** Deletes the account and everything owned by it: resumes, profile, applications, tokens. */
export async function deleteAccount(confirmation: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (confirmation.trim() !== "DELETE") return fail('Type DELETE to confirm.');
  const admin = createAdminClient();

  await disconnectGmail(admin, ctx.user.id).catch(() => {});
  for (const bucket of ["resumes", "evidence"]) {
    const { data: files } = await admin.storage.from(bucket).list(ctx.user.id, { limit: 1000 });
    if (files?.length) await admin.storage.from(bucket).remove(files.map((f) => `${ctx.user.id}/${f.name}`));
  }
  // application_records reference jobs with ON DELETE RESTRICT in the other direction only,
  // so removing the auth user cascades through every user-owned table.
  const { error } = await admin.auth.admin.deleteUser(ctx.user.id);
  if (error) return fail("Could not delete the account. Nothing was removed from the database.");
  await ctx.supabase.auth.signOut();
  redirect("/login");
}

/** Sets only the timezone, used when the device's zone differs from the saved one. */
export async function setTimezone(timeZone: string): Promise<ActionResult> {
  const ctx = await getContext();
  if (typeof timeZone !== "string" || !isValidTimeZone(timeZone)) return { ok: false, error: "Unknown timezone." };
  const { error } = await ctx.supabase.from("job_preferences").update({ timezone: timeZone }).eq("user_id", ctx.user.id);
  if (error) return { ok: false, error: "Could not save the timezone." };
  refresh();
  return { ok: true, message: `Dates now use ${timeZone}.` };
}
