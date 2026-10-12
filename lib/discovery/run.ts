import type { SupabaseClient } from "@supabase/supabase-js";
import type { DiscoveryRunRow, JobRow, PreferencesRow, ProfileRow, SourceResult, SourceRow } from "@/lib/db/types";
import { parseDateFilter } from "@/lib/jobs/dates";
import { HttpClient } from "@/lib/jobs/http";
import { jobColumns, planIngest, withoutRoute, type StoredJobRef } from "@/lib/jobs/ingest";
import { getAdapter } from "@/lib/jobs/sources";
import { SourceError, type NormalizedJob, type SearchQuery } from "@/lib/jobs/types";
import type { LlmProvider } from "@/lib/llm/types";
import { matchesLocation } from "@/lib/locations/normalize";
import { candidateFromProfile, matchPreferences, searchKeywords } from "@/lib/matching/inputs";
import { combineMatch, llmMatch } from "@/lib/matching/llm";
import { scoreJob, type MatchResult } from "@/lib/matching/score";
import { log } from "@/lib/log";
import { CandidateProfileSchema } from "@/lib/resume/schema";

const REF_COLUMNS = "id, source, external_id, dedupe_key, duplicate_of, company_key, title, city, country, canonical_url, apply_resolved_at";
const CHUNK = 200;
/** Below this deterministic score a job is not worth storing for the user at all. */
const KEEP_SCORE = 20;
/** A manual refresh may re-read a source sooner than a scheduled one, but not continuously. */
const MANUAL_FLOOR_MINUTES = 5;

const chunks = <T,>(items: T[], size = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

function must<T>(result: { data: T | null; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data as T;
}

function storedToNormalized(row: JobRow): NormalizedJob {
  return {
    source: row.source as NormalizedJob["source"],
    externalId: row.external_id,
    sourceUrl: row.source_url,
    canonicalUrl: row.canonical_url,
    dedupeKey: row.dedupe_key,
    title: row.title,
    company: row.company,
    companyKey: row.company_key,
    companyWebsite: row.company_website,
    locationText: row.location_text,
    country: row.country,
    region: row.region,
    city: row.city,
    workMode: row.work_mode,
    remoteScope: row.remote_scope,
    employmentType: row.employment_type,
    experienceLevel: row.experience_level,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    salaryCurrency: row.salary_currency,
    salaryPeriod: row.salary_period,
    descriptionText: row.description_text,
    applicationMethod: row.application_method,
    applicationUrl: row.application_url,
    atsProvider: row.ats_provider,
    formSupport: row.form_support,
    contactEmail: row.contact_email,
    contactEmailStatus: row.contact_email_status,
    contactEmailEvidence: row.contact_email_evidence,
    postedAt: row.posted_at,
    sourceMetadata: row.source_metadata,
  };
}

export type DiscoveryDeps = {
  db: SupabaseClient;
  http?: HttpClient;
  /** Absent when no AI provider is configured: discovery still runs, without AI explanations. */
  llm?: LlmProvider | null;
  now?: () => Date;
};

/**
 * Executes one discovery run for one user. Each source is isolated: a failure
 * is recorded against that source and the others carry on. Progress written to
 * the run row is always a real count of work already done.
 */
export async function runDiscovery(run: DiscoveryRunRow, deps: DiscoveryDeps): Promise<void> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const http = deps.http ?? new HttpClient();
  const userId = run.user_id;
  const results: SourceResult[] = [];
  const totals = { seen: 0, fresh: 0, matched: 0 };

  const progress = async (stage: string) => {
    await db
      .from("discovery_runs")
      .update({
        stage,
        source_results: results,
        jobs_seen: totals.seen,
        jobs_new: totals.fresh,
        jobs_matched: totals.matched,
        locked_at: now().toISOString(),
      })
      .eq("id", run.id);
  };

  try {
    const prefs = must(await db.from("job_preferences").select("*").eq("user_id", userId).single(), "preferences") as PreferencesRow;
    const profileRow = must(
      await db.from("candidate_profiles").select("*").eq("user_id", userId).maybeSingle(),
      "profile",
    ) as ProfileRow | null;
    if (!profileRow?.confirmed_at) throw new Error("Confirm your profile before searching for jobs.");
    const profile = CandidateProfileSchema.parse(profileRow.profile);
    if (prefs.emergency_stop) throw new Error("Emergency stop is on. Turn it off in Settings to search again.");

    const sources = must(
      await db.from("job_sources").select("*").eq("user_id", userId).eq("active", true).order("created_at"),
      "sources",
    ) as SourceRow[];
    if (sources.length === 0) throw new Error("No job sources are enabled. Add at least one in Settings.");

    const candidate = candidateFromProfile(profile);
    const matchPrefs = matchPreferences(prefs);
    const dateFilter = parseDateFilter(prefs.date_filter);
    const presetDays: Record<string, number> = { today: 2, "3d": 3, "7d": 7, "14d": 14, "30d": 30 };
    const query: SearchQuery = {
      keywords: searchKeywords(prefs, profile).slice(0, 6),
      countries: prefs.target_countries,
      cities: prefs.target_cities.map((c) => ({ name: c.name, country: c.country })),
      remote: prefs.remote_only || prefs.work_modes.includes("remote"),
      maxAgeDays: presetDays[dateFilter.preset] ?? 45,
    };

    const newMatchJobIds: string[] = [];

    for (const source of sources) {
      const adapter = getAdapter(source.provider);
      const label = source.display_name || adapter?.label || source.provider;
      const result: SourceResult = { source_id: source.id, provider: source.provider, label, status: "ok", fetched: 0, kept: 0, new_jobs: 0 };
      results.push(result);
      await progress(`Reading ${label}`);

      if (!adapter) {
        result.status = "error";
        result.error = "Unknown source type.";
        continue;
      }
      const unavailable = adapter.unavailableReason(source.config);
      if (unavailable) {
        result.status = "not_configured";
        result.error = unavailable;
        await db.from("job_sources").update({ last_status: "not_configured", last_error: unavailable }).eq("id", source.id);
        continue;
      }

      try {
        const floor = run.trigger === "manual" ? MANUAL_FLOOR_MINUTES : adapter.minSyncIntervalMinutes;
        const lastSync = source.last_success_at ? new Date(source.last_success_at).getTime() : 0;
        const syncedRecently = now().getTime() - lastSync < floor * 60_000;

        let jobs: NormalizedJob[];
        let complete = false;
        let syncState = source.sync_state;
        if (syncedRecently) {
          // Recently read: re-evaluate what is already stored instead of hitting the source again.
          jobs = (await loadStoredJobs(db, source, adapter.configKey(source.config))).map(storedToNormalized);
          result.notes = ["Read recently; using stored listings instead of contacting the source again."];
          result.status = "skipped";
        } else {
          const discovered = await adapter.discoverJobs({ config: source.config, syncState: source.sync_state, query, http, now: now() });
          jobs = discovered.jobs;
          complete = discovered.complete;
          syncState = { ...source.sync_state, ...(discovered.syncState ?? {}) };
          if (discovered.notes?.length) result.notes = discovered.notes;
        }
        result.fetched = jobs.length;
        totals.seen += jobs.length;

        // Keep what is in the user's locations and plausibly relevant.
        const kept: { job: NormalizedJob; match: MatchResult }[] = [];
        for (const job of jobs) {
          if (!matchesLocation(job, matchPrefs).matches) continue;
          const match = scoreJob(job, candidate, matchPrefs);
          if (match.score >= KEEP_SCORE || match.factors.title.score >= 40) kept.push({ job, match });
        }
        result.kept = kept.length;

        const { primaryIds, insertedCount } = await persistJobs(db, kept);
        result.new_jobs = insertedCount;
        totals.fresh += insertedCount;

        const created = await upsertMatches(db, userId, source.id, profileRow.profile_version, kept, primaryIds);
        newMatchJobIds.push(...created);
        totals.matched += created.length;

        if (complete && !syncedRecently) {
          await markClosed(db, source.provider, adapter.configKey(source.config), new Set(jobs.map((j) => j.externalId)));
        }

        if (!syncedRecently) {
          await db
            .from("job_sources")
            .update({
              last_sync_at: now().toISOString(),
              last_success_at: now().toISOString(),
              last_status: "ok",
              last_error: null,
              consecutive_failures: 0,
              sync_state: syncState,
            })
            .eq("id", source.id);
        }
      } catch (err) {
        const sourceError = err instanceof SourceError ? err : null;
        result.status = sourceError?.kind === "blocked" ? "blocked" : sourceError?.kind === "not_configured" ? "not_configured" : "error";
        result.error = sourceError?.message ?? "This source failed unexpectedly.";
        if (!sourceError) log.error("discovery.source_failed", { provider: source.provider, error: err as Error });
        await db
          .from("job_sources")
          .update({
            last_sync_at: now().toISOString(),
            last_status: result.status,
            last_error: result.error,
            consecutive_failures: source.consecutive_failures + 1,
          })
          .eq("id", source.id);
      }
    }

    await aiScore(db, deps.llm ?? null, userId, profile, prefs, newMatchJobIds, progress);

    const anySucceeded = results.some((r) => r.status === "ok" || r.status === "skipped");
    await db
      .from("discovery_runs")
      .update({
        status: anySucceeded ? "completed" : "failed",
        stage: null,
        error: anySucceeded ? null : "Every source failed. See the per-source details.",
        source_results: results,
        jobs_seen: totals.seen,
        jobs_new: totals.fresh,
        jobs_matched: totals.matched,
        completed_at: now().toISOString(),
      })
      .eq("id", run.id);
    await db.from("audit_logs").insert({
      user_id: userId,
      action: "discovery.completed",
      resource_type: "discovery_run",
      resource_id: run.id,
      outcome: anySucceeded ? "success" : "failure",
      metadata: { trigger: run.trigger, seen: totals.seen, new_jobs: totals.fresh, matched: totals.matched },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Discovery failed.";
    log.error("discovery.failed", { run: run.id, error: err as Error });
    await db
      .from("discovery_runs")
      .update({ status: "failed", stage: null, error: message.slice(0, 500), source_results: results, completed_at: now().toISOString() })
      .eq("id", run.id);
  }
}

async function loadStoredJobs(db: SupabaseClient, source: SourceRow, configKey: string): Promise<JobRow[]> {
  let q = db.from("jobs").select("*").eq("source", source.provider).eq("status", "open").limit(1000);
  if (["greenhouse", "lever", "ashby"].includes(source.provider)) {
    const prefix = source.provider === "lever" ? configKey.split(":").pop()! : configKey;
    q = q.ilike("external_id", `${prefix.replace(/[%_]/g, "\\$&")}:%`);
  } else {
    q = q.gte("discovered_at", new Date(Date.now() - 30 * 86_400_000).toISOString());
  }
  return must(await q, "stored jobs") as JobRow[];
}

/** Writes jobs and returns, for each external id, the id of the primary record that represents it. */
async function persistJobs(
  db: SupabaseClient,
  kept: { job: NormalizedJob; match: MatchResult }[],
): Promise<{ primaryIds: Map<string, string>; insertedCount: number }> {
  const primaryIds = new Map<string, string>();
  if (kept.length === 0) return { primaryIds, insertedCount: 0 };
  const jobs = kept.map((k) => k.job);
  const skills = new Map(kept.map((k) => [k.job.externalId, { required: k.match.requiredSkills, preferred: k.match.preferredSkills }]));
  const source = jobs[0].source;

  const sameSource: StoredJobRef[] = [];
  for (const ids of chunks(jobs.map((j) => j.externalId))) {
    sameSource.push(...(must(await db.from("jobs").select(REF_COLUMNS).eq("source", source).in("external_id", ids), "known jobs") as StoredJobRef[]));
  }
  const candidates: StoredJobRef[] = [];
  for (const keys of chunks([...new Set(jobs.map((j) => j.companyKey))])) {
    candidates.push(...(must(await db.from("jobs").select(REF_COLUMNS).in("company_key", keys).limit(5000), "candidate jobs") as StoredJobRef[]));
  }
  const urls = [...new Set(jobs.map((j) => j.canonicalUrl).filter((u): u is string => Boolean(u)))];
  for (const group of chunks(urls, 100)) {
    candidates.push(...(must(await db.from("jobs").select(REF_COLUMNS).in("canonical_url", group), "jobs by url") as StoredJobRef[]));
  }

  const plan = planIngest(jobs, sameSource, candidates);
  const verifiedAt = new Date().toISOString();

  for (const group of chunks(plan.updates, 100)) {
    // Refresh in place; dedupe_key and duplicate_of are identity and are left alone.
    await Promise.all(
      group.map((u) => {
        const columns = jobColumns(u.job, skills.get(u.job.externalId)!);
        return db
          .from("jobs")
          .update({ ...(u.keepRoute ? withoutRoute(columns) : columns), last_verified_at: verifiedAt, status: "open", closed_reason: null })
          .eq("id", u.id);
      }),
    );
    for (const u of group) primaryIds.set(u.job.externalId, u.primaryId);
  }

  const primaries = plan.inserts.map((ins, index) => ({ ins, index })).filter(({ ins }) => !ins.duplicateOfId && ins.duplicateOfIndex === null);
  const idByIndex = new Map<number, string>();
  for (const group of chunks(primaries, 100)) {
    const rows = must(
      await db
        .from("jobs")
        .upsert(
          group.map(({ ins }) => ({ ...jobColumns(ins.job, skills.get(ins.job.externalId)!), dedupe_key: ins.dedupeKey, last_verified_at: verifiedAt })),
          { onConflict: "source,external_id" },
        )
        .select("id, external_id"),
      "insert jobs",
    ) as { id: string; external_id: string }[];
    const byExternal = new Map(rows.map((r) => [r.external_id, r.id]));
    for (const { ins, index } of group) {
      const id = byExternal.get(ins.job.externalId);
      if (id) {
        idByIndex.set(index, id);
        primaryIds.set(ins.job.externalId, id);
      }
    }
  }

  const duplicates = plan.inserts.filter((ins) => ins.duplicateOfId || ins.duplicateOfIndex !== null);
  for (const group of chunks(duplicates, 100)) {
    const rows = group
      .map((ins) => {
        const primaryId = ins.duplicateOfId ?? idByIndex.get(ins.duplicateOfIndex!);
        if (!primaryId) return null;
        primaryIds.set(ins.job.externalId, primaryId);
        return {
          ...jobColumns(ins.job, skills.get(ins.job.externalId)!),
          dedupe_key: ins.dedupeKey,
          duplicate_of: primaryId,
          last_verified_at: verifiedAt,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    if (rows.length) must(await db.from("jobs").upsert(rows, { onConflict: "source,external_id" }).select("id"), "insert duplicate jobs");
  }

  return { primaryIds, insertedCount: plan.inserts.length };
}

/** Creates or refreshes the user's match rows. Returns job ids that are new to this user. */
async function upsertMatches(
  db: SupabaseClient,
  userId: string,
  sourceId: string,
  profileVersion: number,
  kept: { job: NormalizedJob; match: MatchResult }[],
  primaryIds: Map<string, string>,
): Promise<string[]> {
  // Several source records can point at one primary; keep the best-scoring view of it.
  const best = new Map<string, MatchResult>();
  for (const { job, match } of kept) {
    const id = primaryIds.get(job.externalId);
    if (!id) continue;
    const current = best.get(id);
    if (!current || match.score > current.score) best.set(id, match);
  }
  const ids = [...best.keys()];
  if (ids.length === 0) return [];

  const existing = new Map<string, { job_id: string; llm_score: number | null; profile_version: number }>();
  for (const group of chunks(ids)) {
    const rows = must(
      await db.from("job_matches").select("job_id, llm_score, profile_version").eq("user_id", userId).in("job_id", group),
      "existing matches",
    ) as { job_id: string; llm_score: number | null; profile_version: number }[];
    for (const r of rows) existing.set(r.job_id, r);
  }

  const scoredAt = new Date().toISOString();
  const inserts: Record<string, unknown>[] = [];
  const created: string[] = [];
  for (const [jobId, match] of best) {
    const prior = existing.get(jobId);
    const deterministic = { deterministic_score: match.score, factors: match.factors, scored_at: scoredAt };
    if (!prior) {
      created.push(jobId);
      inserts.push({
        user_id: userId,
        job_id: jobId,
        source_id: sourceId,
        score: match.score,
        ...deterministic,
        matching: match.matching,
        missing: match.missing,
        concerns: match.concerns,
        explanation: match.explanation,
        recommended_action: match.recommendedAction,
        profile_version: profileVersion,
      });
    } else if (prior.llm_score !== null && prior.profile_version === profileVersion) {
      // Already has an AI assessment for this profile: keep it, refresh only the deterministic part.
      await db.from("job_matches").update(deterministic).eq("user_id", userId).eq("job_id", jobId);
    } else {
      await db
        .from("job_matches")
        .update({
          score: match.score,
          ...deterministic,
          llm_score: null,
          matching: match.matching,
          missing: match.missing,
          concerns: match.concerns,
          explanation: match.explanation,
          recommended_action: match.recommendedAction,
          profile_version: profileVersion,
        })
        .eq("user_id", userId)
        .eq("job_id", jobId);
    }
  }
  for (const group of chunks(inserts, 100)) {
    must(await db.from("job_matches").upsert(group, { onConflict: "user_id,job_id", ignoreDuplicates: true }).select("id"), "insert matches");
  }
  return created;
}

/** A complete listing that no longer contains a stored job is reliable evidence it has closed. */
async function markClosed(db: SupabaseClient, provider: string, configKey: string, listed: Set<string>): Promise<void> {
  const prefix = provider === "lever" ? configKey.split(":").pop()! : configKey;
  const stored = must(
    await db
      .from("jobs")
      .select("id, external_id")
      .eq("source", provider)
      .eq("status", "open")
      .ilike("external_id", `${prefix.replace(/[%_]/g, "\\$&")}:%`)
      .limit(5000),
    "open jobs",
  ) as { id: string; external_id: string }[];
  const gone = stored.filter((j) => !listed.has(j.external_id)).map((j) => j.id);
  for (const group of chunks(gone)) {
    await db
      .from("jobs")
      .update({ status: "closed", closed_reason: "No longer listed by the source", last_verified_at: new Date().toISOString() })
      .in("id", group);
  }
}

/** Adds an AI assessment to the most promising new matches. Failures here never fail the run. */
async function aiScore(
  db: SupabaseClient,
  llm: LlmProvider | null,
  userId: string,
  profile: ReturnType<typeof CandidateProfileSchema.parse>,
  prefs: PreferencesRow,
  newJobIds: string[],
  progress: (stage: string) => Promise<void>,
): Promise<void> {
  if (!llm || prefs.llm_match_top_n <= 0 || newJobIds.length === 0) return;

  const candidates: { job_id: string; deterministic_score: number; factors: MatchResult["factors"]; matching: string[]; missing: string[]; concerns: string[]; explanation: string | null; excluded: boolean }[] = [];
  for (const group of chunks(newJobIds)) {
    candidates.push(
      ...(must(
        await db
          .from("job_matches")
          .select("job_id, deterministic_score, factors, matching, missing, concerns, explanation, excluded")
          .eq("user_id", userId)
          .is("llm_score", null)
          .gte("deterministic_score", 40)
          .in("job_id", group),
        "matches to score",
      ) as typeof candidates),
    );
  }
  const top = candidates.sort((a, b) => b.deterministic_score - a.deterministic_score).slice(0, prefs.llm_match_top_n);

  let done = 0;
  for (const row of top) {
    await progress(`AI match review ${done + 1} of ${top.length}`);
    try {
      const job = must(
        await db.from("jobs").select("title, company, location_text, description_text").eq("id", row.job_id).single(),
        "job",
      ) as { title: string; company: string; location_text: string | null; description_text: string | null };
      const { match } = await llmMatch(
        llm,
        profile,
        { title: job.title, company: job.company, locationText: job.location_text, descriptionText: job.description_text },
        prefs.llm_model ?? undefined,
      );
      const combined = combineMatch(
        {
          score: row.deterministic_score,
          factors: row.factors,
          matching: row.matching,
          missing: row.missing,
          concerns: row.concerns,
          explanation: row.explanation ?? "",
          recommendedAction: "review",
          requiredSkills: [],
          preferredSkills: [],
          excluded: false,
        },
        match,
      );
      await db
        .from("job_matches")
        .update({
          score: combined.score,
          llm_score: match.score,
          matching: combined.matching,
          missing: combined.missing,
          concerns: combined.concerns,
          explanation: combined.explanation,
          recommended_action: combined.recommendedAction,
          scored_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("job_id", row.job_id);
      done++;
    } catch (err) {
      log.warn("discovery.ai_score_failed", { error: err as Error });
      // An unusable answer is specific to one job. Anything else (missing key, no
      // credits, rate limit, outage) will fail the same way for the rest of the
      // list, so stop asking; those jobs keep their rule-based score.
      const perJob = err instanceof Error && (err.name === "LlmOutputError" || err.name === "LlmRefusalError");
      if (!perJob) break;
    }
  }
}
