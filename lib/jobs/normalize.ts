import { isCountryCode, lookupCountry, lookupHub } from "@/lib/locations/data";
import { parseLocation } from "@/lib/locations/normalize";
import { countryOfUniqueCity } from "@/lib/locations/resolve-city";
import { classifyApplication } from "./classify";
import { parsePostedAt } from "./dates";
import { canonicalizeUrl, dedupeKey, htmlToText, inferSeniority, normalizeCompany, normalizeEmploymentType } from "./text";
import type { NormalizedJob, RawJob, SourceProvider } from "./types";

const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
};

const positive = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null);

function httpsUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  try {
    const url = new URL(input.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Turns one source record into the common schema. Returns null when the record
 * lacks the minimum needed to be a job (an id, a title and a company).
 * Anything a source does not provide stays null; nothing is filled in by guesswork.
 */
export function buildJob(source: SourceProvider, raw: RawJob, now = new Date()): NormalizedJob | null {
  const title = clean(raw.title);
  const company = clean(raw.company);
  const externalId = clean(String(raw.externalId ?? ""));
  if (!title || !company || !externalId) return null;

  const descriptionText = clean(raw.descriptionText) ? raw.descriptionText!.trim() : htmlToText(raw.descriptionHtml) || null;
  const parsed = parseLocation(raw.locationText);

  // Structured fields from the source take precedence over free-text parsing.
  let country = parsed.country;
  if (raw.country) {
    const code = raw.country.trim();
    country = isCountryCode(code.toUpperCase()) && code.length === 2 ? code.toUpperCase() : (lookupCountry(code) ?? country);
  }
  let city = parsed.city;
  if (raw.city) {
    const hub = lookupHub(raw.city);
    city = hub && (!country || hub.country === country) ? hub.city : clean(raw.city);
    if (hub && !country) country = hub.country;
  }
  // Some sources give a bare city. Accept its country only when the name is unambiguous worldwide.
  if (!country && city) country = countryOfUniqueCity(city);

  const workMode = raw.workMode ?? parsed.workMode;
  const remoteScope = clean(raw.remoteScope) ?? parsed.remoteScope;
  const sourceUrl = httpsUrl(raw.sourceUrl);
  const applicationUrl = httpsUrl(raw.applicationUrl) ?? sourceUrl;

  const application = classifyApplication({
    description: descriptionText,
    applicationUrl,
    isAggregatorLink: raw.isAggregatorLink,
    directPosting: raw.directPosting,
  });

  const salaryMin = positive(raw.salaryMin);
  const salaryMax = positive(raw.salaryMax);

  return {
    source,
    externalId,
    sourceUrl,
    canonicalUrl: canonicalizeUrl(applicationUrl ?? sourceUrl),
    dedupeKey: dedupeKey({ company, title, city, country, workMode }),
    title,
    company,
    companyKey: normalizeCompany(company),
    companyWebsite: httpsUrl(raw.companyWebsite),
    locationText: clean(raw.locationText),
    country,
    region: parsed.region,
    city,
    workMode,
    remoteScope,
    employmentType: normalizeEmploymentType(raw.employmentType),
    experienceLevel: inferSeniority(title),
    salaryMin,
    salaryMax: salaryMax && salaryMin && salaryMax < salaryMin ? null : salaryMax,
    salaryCurrency: salaryMin || salaryMax ? clean(raw.salaryCurrency)?.toUpperCase() ?? null : null,
    salaryPeriod: salaryMin || salaryMax ? clean(raw.salaryPeriod) : null,
    descriptionText,
    applicationMethod: application.method,
    applicationUrl: application.applicationUrl,
    atsProvider: application.atsProvider,
    formSupport: application.formSupport,
    contactEmail: application.contact?.email ?? null,
    contactEmailStatus: application.contact?.status ?? null,
    contactEmailEvidence: application.contact?.evidence ?? null,
    postedAt: parsePostedAt(raw.postedAt, now),
    sourceMetadata: raw.metadata ?? {},
  };
}

export function buildJobs(source: SourceProvider, raws: RawJob[], now = new Date()): NormalizedJob[] {
  const seen = new Set<string>();
  const out: NormalizedJob[] = [];
  for (const raw of raws) {
    const job = buildJob(source, raw, now);
    if (!job || seen.has(job.externalId)) continue;
    seen.add(job.externalId);
    out.push(job);
  }
  return out;
}
