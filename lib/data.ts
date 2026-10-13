import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { requireUser, type SessionUser } from "@/lib/auth/dal";
import type {
  AnswerRow,
  ApplicationRow,
  BatchItemRow,
  BatchRow,
  ConnectionRow,
  DashboardStats,
  DiscoveryRunRow,
  EmailRow,
  FormRunRow,
  JobFeedRow,
  PreferencesRow,
  ProfileRow,
  ResumeRow,
  SourceRow,
} from "@/lib/db/types";
import { parseDateFilter, resolveDateRange, type DateFilter } from "@/lib/jobs/dates";
import { createClient, type UserClient } from "@/lib/supabase/server";

/**
 * Read side of the app. Every function here goes through the signed-in
 * user's Supabase client, so row-level security applies to all of it.
 */

export type AppContext = {
  user: SessionUser;
  supabase: UserClient;
  prefs: PreferencesRow;
  profile: ProfileRow | null;
};

export const getContext = cache(async (): Promise<AppContext> => {
  const user = await requireUser();
  const supabase = await createClient();
  const [prefsResult, profileResult] = await Promise.all([
    supabase.from("job_preferences").select("*").eq("user_id", user.id).maybeSingle(),
    supabase.from("candidate_profiles").select("*").eq("user_id", user.id).maybeSingle(),
  ]);
  let prefs = prefsResult.data as PreferencesRow | null;
  if (!prefs) {
    // The sign-up trigger normally creates this row; cover accounts that predate it.
    const created = await supabase.from("job_preferences").insert({ user_id: user.id }).select("*").single();
    prefs = created.data as PreferencesRow | null;
  }
  if (!prefs) throw new Error("Could not load your preferences. Check that the database migrations have been applied.");
  return { user, supabase, prefs, profile: (profileResult.data as ProfileRow | null) ?? null };
});

/** For pages that only make sense once the profile has been reviewed and confirmed. */
export async function requireOnboarded(): Promise<AppContext & { profile: ProfileRow }> {
  const ctx = await getContext();
  if (!ctx.profile?.confirmed_at) redirect("/onboarding");
  return ctx as AppContext & { profile: ProfileRow };
}

export async function getResumes(ctx: AppContext): Promise<ResumeRow[]> {
  const { data } = await ctx.supabase
    .from("resumes")
    .select("id, user_id, storage_path, original_filename, mime_type, size_bytes, sha256, label, is_default, extraction_method, extraction_status, extraction_error, created_at")
    .order("created_at", { ascending: false });
  return (data as ResumeRow[] | null) ?? [];
}

export async function getSources(ctx: AppContext): Promise<SourceRow[]> {
  const { data } = await ctx.supabase.from("job_sources").select("*").order("created_at");
  return (data as SourceRow[] | null) ?? [];
}

export async function getGmailConnection(ctx: AppContext): Promise<ConnectionRow | null> {
  const { data } = await ctx.supabase.from("integration_connections").select("*").eq("provider", "gmail").maybeSingle();
  return (data as ConnectionRow | null) ?? null;
}

export async function getAnswers(ctx: AppContext): Promise<AnswerRow[]> {
  const { data } = await ctx.supabase.from("approved_answers").select("*").order("updated_at", { ascending: false });
  return (data as AnswerRow[] | null) ?? [];
}

export async function getDashboardStats(ctx: AppContext): Promise<DashboardStats> {
  const { data, error } = await ctx.supabase.rpc("dashboard_stats");
  if (error || !data) throw new Error("Could not load dashboard statistics.");
  return data as DashboardStats;
}

export async function getLatestDiscoveryRun(ctx: AppContext): Promise<DiscoveryRunRow | null> {
  const { data } = await ctx.supabase.from("discovery_runs").select("*").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as DiscoveryRunRow | null) ?? null;
}

// ---------------------------------------------------------------------------
// job search
// ---------------------------------------------------------------------------
export type JobSort = "score" | "posted" | "discovered" | "company" | "location" | "level";

export type JobFilters = {
  q: string;
  countries: string[];
  cities: { name: string; country: string }[];
  remoteWorldwide: boolean;
  date: DateFilter;
  minScore: number;
  salaryMin: number | null;
  workModes: string[];
  employmentTypes: string[];
  levels: string[];
  methods: string[];
  view: "active" | "saved" | "excluded" | "all";
  sort: JobSort;
  page: number;
};

export const PAGE_SIZE = 30;

const FEED_COLUMNS =
  "match_id, job_id, source, source_url, title, company, company_website, location_text, country, city, work_mode, remote_scope, employment_type, experience_level, salary_min, salary_max, salary_currency, salary_period, description_text, required_skills, preferred_skills, application_method, application_url, ats_provider, form_support, contact_email, contact_email_status, contact_email_evidence, posted_at, discovered_at, job_status, score, deterministic_score, llm_score, factors, matching, missing, concerns, explanation, recommended_action, feedback, saved, excluded, applied_elsewhere, first_seen_at, application_id, application_status, application_method_used, is_applied_or_in_flight";

const list = (value: string | string[] | undefined): string[] =>
  (Array.isArray(value) ? value : value ? value.split(",") : []).map((s) => s.trim()).filter(Boolean);

/** Quotes a value for a PostgREST filter list. */
const pg = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** URL parameters win; anything absent falls back to the saved preferences. */
export function parseJobFilters(params: Record<string, string | string[] | undefined>, prefs: PreferencesRow): JobFilters {
  const has = (key: string) => params[key] !== undefined;
  const one = (key: string) => (Array.isArray(params[key]) ? params[key]![0] : (params[key] as string | undefined));
  const submitted = has("f");

  const countries = submitted ? list(params.country) : prefs.target_countries;
  // City names can contain commas ("Washington, D.C."), so each arrives as its own parameter.
  const rawCities = Array.isArray(params.city) ? params.city : params.city ? [params.city] : [];
  const cityParams = rawCities.map((c) => {
    const [country, ...rest] = c.split(":");
    return { country, name: rest.join(":") };
  });
  const cities = (submitted ? cityParams : prefs.target_cities.map((c) => ({ name: c.name, country: c.country }))).filter(
    (c) => c.name && countries.includes(c.country),
  );

  const saved = parseDateFilter(prefs.date_filter);
  const date: DateFilter = submitted
    ? parseDateFilter({ preset: one("posted"), from: one("from"), to: one("to"), includeUnknown: one("unknown") === "1" })
    : saved;

  const sort = (["score", "posted", "discovered", "company", "location", "level"] as JobSort[]).find((s) => s === one("sort")) ?? "score";
  const view = (["active", "saved", "excluded", "all"] as const).find((v) => v === one("view")) ?? "active";
  const num = (key: string, fallback: number | null) => {
    const n = Number(one(key));
    return one(key) !== undefined && one(key) !== "" && Number.isFinite(n) ? n : fallback;
  };

  return {
    q: (one("q") ?? "").trim().slice(0, 120),
    countries,
    cities,
    remoteWorldwide: submitted ? one("worldwide") === "1" : prefs.remote_worldwide,
    date,
    minScore: Math.max(0, Math.min(100, num("score", prefs.min_match_score) ?? 0)),
    salaryMin: num("salary", null),
    workModes: submitted ? list(params.mode) : prefs.work_modes,
    employmentTypes: submitted ? list(params.type) : prefs.employment_types,
    levels: submitted ? list(params.level) : prefs.seniority,
    methods: list(params.method),
    view,
    sort,
    page: Math.max(1, Math.floor(num("page", 1) ?? 1)),
  };
}

export async function searchJobs(
  ctx: AppContext,
  filters: JobFilters,
): Promise<{ jobs: JobFeedRow[]; total: number; pages: number }> {
  let q = ctx.supabase.from("job_feed").select(FEED_COLUMNS, { count: "exact" });

  if (filters.view === "active") {
    // A job with an application, at any stage, lives in the application lists and not in new results.
    q = q.eq("excluded", false).eq("applied_elsewhere", false).is("application_id", null).eq("job_status", "open");
  } else if (filters.view === "saved") {
    q = q.eq("saved", true).eq("excluded", false).is("application_id", null);
  } else if (filters.view === "excluded") {
    q = q.eq("excluded", true);
  }

  if (filters.q) q = q.textSearch("search_tsv", filters.q, { type: "websearch", config: "simple" });
  if (filters.minScore > 0) q = q.gte("score", filters.minScore);
  if (filters.workModes.length) q = q.in("work_mode", filters.workModes);
  if (filters.employmentTypes.length) q = q.in("employment_type", filters.employmentTypes);
  if (filters.levels.length) q = q.in("experience_level", filters.levels);
  if (filters.methods.length) q = q.in("application_method", filters.methods);
  if (filters.salaryMin) q = q.or(`salary_min.gte.${filters.salaryMin},salary_max.gte.${filters.salaryMin}`);

  if (filters.countries.length) {
    const clauses: string[] = [];
    for (const country of filters.countries) {
      const cities = filters.cities.filter((c) => c.country === country).map((c) => c.name);
      if (cities.length) {
        clauses.push(`and(country.eq.${country},city.in.(${cities.map(pg).join(",")}))`);
        clauses.push(`and(country.eq.${country},work_mode.eq.remote)`);
      } else {
        clauses.push(`country.eq.${country}`);
      }
    }
    if (filters.remoteWorldwide) clauses.push("and(work_mode.eq.remote,remote_scope.eq.worldwide)", "and(work_mode.eq.remote,country.is.null)");
    q = q.or(clauses.join(","));
  }

  // Always the original posting date, never the date we found the job.
  const range = resolveDateRange(filters.date, ctx.prefs.timezone);
  if (range.from || range.to) {
    if (range.includeUnknown) {
      const bounds = [
        range.from ? `posted_at.gte.${pg(range.from.toISOString())}` : null,
        range.to ? `posted_at.lt.${pg(range.to.toISOString())}` : null,
      ].filter(Boolean);
      q = q.or(`${bounds.length > 1 ? `and(${bounds.join(",")})` : bounds[0]},posted_at.is.null`);
    } else {
      if (range.from) q = q.gte("posted_at", range.from.toISOString());
      if (range.to) q = q.lt("posted_at", range.to.toISOString());
    }
  } else if (!range.includeUnknown) {
    q = q.not("posted_at", "is", null);
  }

  switch (filters.sort) {
    case "posted":
      q = q.order("posted_at", { ascending: false, nullsFirst: false });
      break;
    case "discovered":
      q = q.order("first_seen_at", { ascending: false });
      break;
    case "company":
      q = q.order("company", { ascending: true });
      break;
    case "location":
      q = q.order("country", { ascending: true, nullsFirst: false }).order("city", { ascending: true, nullsFirst: false });
      break;
    case "level":
      q = q.order("experience_level", { ascending: true, nullsFirst: false });
      break;
    default:
      q = q.order("score", { ascending: false });
  }
  q = q.order("job_id", { ascending: true });

  const from = (filters.page - 1) * PAGE_SIZE;
  const { data, count, error } = await q.range(from, from + PAGE_SIZE - 1);
  if (error) throw new Error("Could not load jobs.");
  const total = count ?? 0;
  return { jobs: (data as unknown as JobFeedRow[] | null) ?? [], total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** Open jobs of one application method that the user has not started an application for. */
export async function getEligibleJobs(ctx: AppContext, method: "email" | "form", limit = 60): Promise<JobFeedRow[]> {
  const { data } = await ctx.supabase
    .from("job_feed")
    .select(FEED_COLUMNS)
    .eq("application_method", method)
    .eq("excluded", false)
    .eq("applied_elsewhere", false)
    .eq("job_status", "open")
    .is("application_id", null)
    .gte("score", ctx.prefs.min_match_score)
    .order("score", { ascending: false })
    .limit(limit);
  return (data as unknown as JobFeedRow[] | null) ?? [];
}

/** All source records for one logical job, so every link can be shown. */
export async function getJobSourceLinks(ctx: AppContext, jobId: string): Promise<{ source: string; source_url: string | null }[]> {
  const { data } = await ctx.supabase.from("jobs").select("source, source_url").or(`id.eq.${jobId},duplicate_of.eq.${jobId}`);
  return (data as { source: string; source_url: string | null }[] | null) ?? [];
}

// ---------------------------------------------------------------------------
// applications
// ---------------------------------------------------------------------------
export type ApplicationJob = Pick<
  JobFeedRow,
  | "title" | "company" | "location_text" | "country" | "city" | "work_mode" | "posted_at" | "source" | "source_url"
  | "application_url" | "ats_provider" | "form_support" | "contact_email" | "contact_email_status" | "contact_email_evidence"
  | "description_text"
> & { id: string; status: string };

export type ApplicationView = ApplicationRow & {
  job: ApplicationJob;
  email: EmailRow | null;
  score: number | null;
  missing: string[];
  latestRun: FormRunRow | null;
  item: BatchItemRow | null;
};

const JOB_COLUMNS =
  "id, title, company, location_text, country, city, work_mode, posted_at, source, source_url, application_url, ats_provider, form_support, contact_email, contact_email_status, contact_email_evidence, description_text, status";

export async function getApplications(
  ctx: AppContext,
  options: { method?: "email" | "form"; statuses?: string[]; limit?: number },
): Promise<ApplicationView[]> {
  let q = ctx.supabase.from("application_records").select("*").order("updated_at", { ascending: false }).limit(options.limit ?? 300);
  if (options.method) q = q.eq("method", options.method);
  if (options.statuses?.length) q = q.in("status", options.statuses);
  const { data: apps } = await q;
  const rows = (apps as ApplicationRow[] | null) ?? [];
  if (rows.length === 0) return [];

  const ids = rows.map((a) => a.id);
  const jobIds = [...new Set(rows.map((a) => a.job_id))];
  const [jobs, emails, matches, runs, items] = await Promise.all([
    ctx.supabase.from("jobs").select(JOB_COLUMNS).in("id", jobIds),
    ctx.supabase.from("application_emails").select("*").in("application_id", ids),
    ctx.supabase.from("job_matches").select("job_id, score, missing").in("job_id", jobIds),
    ctx.supabase.from("application_form_runs").select("*").in("application_id", ids).order("started_at", { ascending: false }),
    ctx.supabase.from("automation_batch_items").select("*").in("application_id", ids).order("created_at", { ascending: false }),
  ]);

  const jobById = new Map(((jobs.data as ApplicationJob[] | null) ?? []).map((j) => [j.id, j]));
  const emailByApp = new Map(((emails.data as EmailRow[] | null) ?? []).map((e) => [e.application_id, e]));
  const matchByJob = new Map(((matches.data as { job_id: string; score: number; missing: string[] }[] | null) ?? []).map((m) => [m.job_id, m]));
  const runByApp = new Map<string, FormRunRow>();
  for (const run of (runs.data as FormRunRow[] | null) ?? []) if (!runByApp.has(run.application_id)) runByApp.set(run.application_id, run);
  const itemByApp = new Map<string, BatchItemRow>();
  for (const item of (items.data as BatchItemRow[] | null) ?? []) if (!itemByApp.has(item.application_id)) itemByApp.set(item.application_id, item);

  return rows
    .filter((a) => jobById.has(a.job_id))
    .map((a) => ({
      ...a,
      job: jobById.get(a.job_id)!,
      email: emailByApp.get(a.id) ?? null,
      score: matchByJob.get(a.job_id)?.score ?? null,
      missing: matchByJob.get(a.job_id)?.missing ?? [],
      latestRun: runByApp.get(a.id) ?? null,
      item: itemByApp.get(a.id) ?? null,
    }));
}

export type BatchView = BatchRow & { items: BatchItemRow[]; counts: Record<string, number> };

export async function getBatches(ctx: AppContext, types: BatchRow["batch_type"][], limit = 5): Promise<BatchView[]> {
  const { data: batches } = await ctx.supabase
    .from("automation_batches")
    .select("*")
    .in("batch_type", types)
    .order("created_at", { ascending: false })
    .limit(limit);
  const rows = (batches as BatchRow[] | null) ?? [];
  if (rows.length === 0) return [];
  const { data: items } = await ctx.supabase.from("automation_batch_items").select("*").in("batch_id", rows.map((b) => b.id)).order("created_at");
  const all = (items as BatchItemRow[] | null) ?? [];
  return rows.map((b) => {
    const mine = all.filter((i) => i.batch_id === b.id);
    const counts: Record<string, number> = {};
    for (const i of mine) counts[i.status] = (counts[i.status] ?? 0) + 1;
    return { ...b, items: mine, counts };
  });
}

export async function getApplicationEvents(ctx: AppContext, applicationIds: string[]) {
  if (applicationIds.length === 0) return [];
  const { data } = await ctx.supabase
    .from("application_events")
    .select("application_id, from_status, to_status, note, created_at")
    .in("application_id", applicationIds)
    .order("created_at", { ascending: true });
  return (data as { application_id: string; from_status: string | null; to_status: string; note: string | null; created_at: string }[] | null) ?? [];
}
