import { fold } from "@/lib/locations/data";
import { titleSimilarity } from "./text";
import type { NormalizedJob } from "./types";

/** The few columns of a stored job needed to decide whether an incoming one is the same posting. */
export type StoredJobRef = {
  id: string;
  source: string;
  external_id: string;
  dedupe_key: string;
  duplicate_of: string | null;
  company_key: string;
  title: string;
  city: string | null;
  country: string | null;
  canonical_url: string | null;
  apply_resolved_at?: string | null;
};

export type PlannedInsert = {
  job: NormalizedJob;
  /** Cluster key actually stored: inherited from the primary when this is a duplicate. */
  dedupeKey: string;
  /** Existing primary this duplicates, if any. */
  duplicateOfId: string | null;
  /** Index (within `inserts`) of a new primary this duplicates, if any. */
  duplicateOfIndex: number | null;
};

export type IngestPlan = {
  /** Already known by (source, external id): refresh in place, identity untouched. */
  updates: { id: string; primaryId: string; job: NormalizedJob; keepRoute: boolean }[];
  inserts: PlannedInsert[];
};

const SIMILAR_TITLE = 0.8;
const samePlace = (a: { city: string | null; country: string | null }, b: { city: string | null; country: string | null }) =>
  a.city && b.city ? fold(a.city) === fold(b.city) && (!a.country || !b.country || a.country === b.country) : !a.city && !b.city && a.country === b.country;

/**
 * Decides, without touching the database, what to do with each incoming job:
 * refresh a known record, link it to the posting it duplicates, or add it as new.
 * Matching is tried in order of confidence: same application URL, same
 * normalised company/title/place, then a near-identical title at the same company and place.
 */
export function planIngest(incoming: NormalizedJob[], sameSource: StoredJobRef[], candidates: StoredJobRef[]): IngestPlan {
  const known = new Map(sameSource.map((j) => [`${j.source}:${j.external_id}`, j]));
  const byUrl = new Map<string, StoredJobRef>();
  const byKey = new Map<string, StoredJobRef>();
  const byCompany = new Map<string, StoredJobRef[]>();
  // Prefer primaries as link targets so chains never form.
  for (const c of [...candidates].sort((a, b) => Number(a.duplicate_of !== null) - Number(b.duplicate_of !== null))) {
    if (c.canonical_url && !byUrl.has(c.canonical_url)) byUrl.set(c.canonical_url, c);
    if (!byKey.has(c.dedupe_key)) byKey.set(c.dedupe_key, c);
    byCompany.set(c.company_key, [...(byCompany.get(c.company_key) ?? []), c]);
  }

  const plan: IngestPlan = { updates: [], inserts: [] };
  const newPrimaryByUrl = new Map<string, number>();
  const newPrimaryByKey = new Map<string, number>();
  const newPrimariesByCompany = new Map<string, number[]>();

  for (const job of incoming) {
    const existing = known.get(`${job.source}:${job.externalId}`);
    if (existing) {
      plan.updates.push({ id: existing.id, primaryId: existing.duplicate_of ?? existing.id, job, keepRoute: Boolean(existing.apply_resolved_at) });
      continue;
    }

    const stored =
      (job.canonicalUrl ? byUrl.get(job.canonicalUrl) : undefined) ??
      byKey.get(job.dedupeKey) ??
      (byCompany.get(job.companyKey) ?? []).find(
        (c) => samePlace(c, job) && titleSimilarity(c.title, job.title) >= SIMILAR_TITLE,
      );
    if (stored) {
      plan.inserts.push({
        job,
        dedupeKey: stored.dedupe_key,
        duplicateOfId: stored.duplicate_of ?? stored.id,
        duplicateOfIndex: null,
      });
      continue;
    }

    const batchIndex =
      (job.canonicalUrl ? newPrimaryByUrl.get(job.canonicalUrl) : undefined) ??
      newPrimaryByKey.get(job.dedupeKey) ??
      (newPrimariesByCompany.get(job.companyKey) ?? []).find((i) => {
        const other = plan.inserts[i].job;
        return samePlace(other, job) && titleSimilarity(other.title, job.title) >= SIMILAR_TITLE;
      });
    if (batchIndex !== undefined) {
      plan.inserts.push({
        job,
        dedupeKey: plan.inserts[batchIndex].dedupeKey,
        duplicateOfId: null,
        duplicateOfIndex: batchIndex,
      });
      continue;
    }

    const index = plan.inserts.length;
    plan.inserts.push({ job, dedupeKey: job.dedupeKey, duplicateOfId: null, duplicateOfIndex: null });
    if (job.canonicalUrl) newPrimaryByUrl.set(job.canonicalUrl, index);
    newPrimaryByKey.set(job.dedupeKey, index);
    newPrimariesByCompany.set(job.companyKey, [...(newPrimariesByCompany.get(job.companyKey) ?? []), index]);
  }
  return plan;
}

/**
 * The feed only knows the link back to the job board. Once the employer's own
 * application page has been found, a refresh must not put the board link back.
 */
export function withoutRoute<T extends Record<string, unknown>>(columns: T): Partial<T> {
  const rest: Record<string, unknown> = { ...columns };
  for (const key of ["application_method", "application_url", "ats_provider", "form_support"]) delete rest[key];
  return rest as Partial<T>;
}

/** Column mapping for the jobs table. Identity columns are added by the caller. */
export function jobColumns(job: NormalizedJob, skills: { required: string[]; preferred: string[] }) {
  return {
    source: job.source,
    external_id: job.externalId,
    source_url: job.sourceUrl,
    canonical_url: job.canonicalUrl,
    title: job.title,
    company: job.company,
    company_key: job.companyKey,
    company_website: job.companyWebsite,
    location_text: job.locationText,
    country: job.country,
    region: job.region,
    city: job.city,
    work_mode: job.workMode,
    remote_scope: job.remoteScope,
    employment_type: job.employmentType,
    experience_level: job.experienceLevel,
    salary_min: job.salaryMin,
    salary_max: job.salaryMax,
    salary_currency: job.salaryCurrency,
    salary_period: job.salaryPeriod,
    description_text: job.descriptionText,
    required_skills: skills.required,
    preferred_skills: skills.preferred,
    application_method: job.applicationMethod,
    application_url: job.applicationUrl,
    ats_provider: job.atsProvider,
    form_support: job.formSupport,
    contact_email: job.contactEmail,
    contact_email_status: job.contactEmailStatus,
    contact_email_evidence: job.contactEmailEvidence,
    posted_at: job.postedAt,
    source_metadata: job.sourceMetadata,
  };
}
