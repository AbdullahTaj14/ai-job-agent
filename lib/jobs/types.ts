import { z } from "zod";
import type { WorkMode } from "@/lib/locations/normalize";
import type { HttpClient } from "./http";

export const SOURCE_PROVIDERS = [
  "greenhouse",
  "lever",
  "ashby",
  "adzuna",
  "jooble",
  "remotive",
  "arbeitnow",
  "himalayas",
  "jobicy",
  "hn_hiring",
  "remoteok",
  "weworkremotely",
  "workingnomads",
  "themuse",
  "career_page",
] as const;
export type SourceProvider = (typeof SOURCE_PROVIDERS)[number];

/** The single shape every source is normalised into before it touches the database. */
export type NormalizedJob = {
  source: SourceProvider;
  externalId: string;
  sourceUrl: string | null;
  canonicalUrl: string | null;
  dedupeKey: string;
  title: string;
  company: string;
  companyKey: string;
  companyWebsite: string | null;
  locationText: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  workMode: WorkMode | null;
  remoteScope: string | null;
  employmentType: string | null;
  experienceLevel: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  descriptionText: string | null;
  applicationMethod: "email" | "form" | "external" | "unknown";
  applicationUrl: string | null;
  atsProvider: string | null;
  formSupport: "supported" | "unsupported" | "unknown";
  contactEmail: string | null;
  contactEmailStatus: "listed_in_posting" | "unverified" | null;
  contactEmailEvidence: string | null;
  /** ISO timestamp of the original posting, or null when the source does not say. */
  postedAt: string | null;
  sourceMetadata: Record<string, unknown>;
};

/** What an adapter hands to buildJob(); everything else is derived centrally. */
export type RawJob = {
  externalId: string;
  title: string;
  company: string;
  companyWebsite?: string | null;
  sourceUrl?: string | null;
  applicationUrl?: string | null;
  isAggregatorLink?: boolean;
  /**
   * The posting was written by the employer in a forum where replying by email
   * is the normal way to apply, so "email me at ..." counts as an application route.
   */
  directPosting?: boolean;
  locationText?: string | null;
  /** Structured hints from the source, used when the free-text location is ambiguous. */
  country?: string | null;
  city?: string | null;
  workMode?: WorkMode | null;
  remoteScope?: string | null;
  employmentType?: string | null;
  descriptionHtml?: string | null;
  descriptionText?: string | null;
  postedAt?: unknown;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  metadata?: Record<string, unknown>;
};

export type SearchQuery = {
  /** Role titles and keywords to search for, most important first. */
  keywords: string[];
  countries: string[];
  cities: { name: string; country: string }[];
  remote: boolean;
  maxAgeDays: number | null;
};

export type DiscoverContext = {
  config: Record<string, unknown>;
  syncState: Record<string, unknown>;
  query: SearchQuery;
  http: HttpClient;
  now: Date;
};

export type DiscoverResult = {
  jobs: NormalizedJob[];
  /**
   * True when the adapter returned the source's entire current listing, so
   * postings that disappeared can be marked closed. Keyword searches are never complete.
   */
  complete: boolean;
  syncState?: Record<string, unknown>;
  notes?: string[];
};

export type CompanyDetails = { name: string; website: string | null };

/**
 * Contract for a job source. Adding a provider means implementing this and
 * registering it in sources/index.ts; nothing else changes.
 */
export interface JobSourceAdapter {
  readonly provider: SourceProvider;
  readonly label: string;
  /** Minimum minutes between syncs of the same source, to avoid re-crawling. */
  readonly minSyncIntervalMinutes: number;
  readonly configSchema: z.ZodType<Record<string, unknown>>;
  /** Stable identity of one configured instance (for example a board token). */
  configKey(config: Record<string, unknown>): string;
  /** Missing credentials etc. Returns null when the source can run. */
  unavailableReason(config: Record<string, unknown>): string | null;
  discoverJobs(ctx: DiscoverContext): Promise<DiscoverResult>;
  getJobDetails?(ctx: DiscoverContext, externalId: string): Promise<NormalizedJob | null>;
  getCompanyDetails?(ctx: DiscoverContext): Promise<CompanyDetails | null>;
}

/** Derived from the normalised job, so every adapter answers these the same way. */
export const getApplicationMethod = (job: NormalizedJob) => job.applicationMethod;
export const getApplicationUrl = (job: NormalizedJob) => job.applicationUrl;

export class SourceError extends Error {
  constructor(
    message: string,
    public readonly kind: "blocked" | "not_found" | "rate_limited" | "network" | "invalid_response" | "not_configured",
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = "SourceError";
  }
}
