import { z } from "zod";
import { env } from "@/lib/env";
import { countryName } from "@/lib/locations/data";
import { buildJobs } from "../normalize";
import { SourceError, type JobSourceAdapter, type RawJob } from "../types";

const empty = z.object({}).passthrough();
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Keeps keyword searches bounded: a few terms, a few pages, never an open-ended crawl. */
const MAX_KEYWORDS = 4;

// ---------------------------------------------------------------------------
// Adzuna (authorised API, key required). Country-scoped search.
// ---------------------------------------------------------------------------
export const ADZUNA_COUNTRIES = [
  "AT", "AU", "BE", "BR", "CA", "CH", "DE", "ES", "FR", "GB", "IN", "IT", "MX", "NL", "NZ", "PL", "SG", "US", "ZA",
];

export const adzuna: JobSourceAdapter = {
  provider: "adzuna",
  label: "Adzuna job search",
  minSyncIntervalMinutes: 60,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () =>
    env.adzunaAppId && env.adzunaAppKey ? null : "Set ADZUNA_APP_ID and ADZUNA_APP_KEY to enable Adzuna.",

  async discoverJobs(ctx) {
    const appId = env.adzunaAppId;
    const appKey = env.adzunaAppKey;
    if (!appId || !appKey) throw new SourceError("Adzuna credentials are not configured.", "not_configured", false);

    const countries = ctx.query.countries.filter((c) => ADZUNA_COUNTRIES.includes(c));
    const notes: string[] = [];
    const skipped = ctx.query.countries.filter((c) => !ADZUNA_COUNTRIES.includes(c));
    if (skipped.length) notes.push(`Adzuna has no coverage for: ${skipped.map((c) => countryName(c)).join(", ")}.`);
    if (countries.length === 0) return { jobs: [], complete: false, notes };

    const keywords = ctx.query.keywords.slice(0, MAX_KEYWORDS);
    if (keywords.length === 0) return { jobs: [], complete: false, notes: [...notes, "No role keywords to search for."] };

    const raws: RawJob[] = [];
    for (const country of countries.slice(0, 8)) {
      const params = new URLSearchParams({
        app_id: appId,
        app_key: appKey,
        results_per_page: "50",
        what_or: keywords.join(" "),
        sort_by: "date",
      });
      if (ctx.query.maxAgeDays) params.set("max_days_old", String(ctx.query.maxAgeDays));
      const data = obj(
        await ctx.http.json(`https://api.adzuna.com/v1/api/jobs/${country.toLowerCase()}/search/1?${params}`, {
          headers: { accept: "application/json" },
        }),
      );
      for (const item of arr(data.results)) {
        const r = obj(item);
        const area = arr(obj(r.location).area).map(String);
        raws.push({
          externalId: `${country}:${String(r.id ?? "")}`,
          title: (str(r.title) ?? "").replace(/<\/?strong>/g, ""),
          company: str(obj(r.company).display_name) ?? "",
          sourceUrl: str(r.redirect_url),
          applicationUrl: str(r.redirect_url),
          isAggregatorLink: true,
          locationText: str(obj(r.location).display_name),
          country,
          city: area.length > 1 ? area[area.length - 1] : null,
          employmentType: [str(r.contract_time), str(r.contract_type)].filter(Boolean).join(" ") || null,
          descriptionText: (str(r.description) ?? "").replace(/<\/?strong>/g, ""),
          postedAt: r.created ?? null,
          salaryMin: num(r.salary_min),
          salaryMax: num(r.salary_max),
          salaryPeriod: "year",
          metadata: { description_is_excerpt: true, category: obj(r.category).label ?? null },
        });
      }
    }
    return { jobs: buildJobs("adzuna", raws, ctx.now), complete: false, notes };
  },
};

// ---------------------------------------------------------------------------
// Jooble (authorised API, key required). Covers the GCC/Middle East too.
// ---------------------------------------------------------------------------
export const jooble: JobSourceAdapter = {
  provider: "jooble",
  label: "Jooble job search",
  minSyncIntervalMinutes: 60,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => (env.joobleApiKey ? null : "Set JOOBLE_API_KEY to enable Jooble."),

  async discoverJobs(ctx) {
    const key = env.joobleApiKey;
    if (!key) throw new SourceError("Jooble credentials are not configured.", "not_configured", false);
    const keywords = ctx.query.keywords.slice(0, MAX_KEYWORDS);
    if (keywords.length === 0) return { jobs: [], complete: false, notes: ["No role keywords to search for."] };

    // One request per place: selected cities first, otherwise whole countries.
    const places = (
      ctx.query.cities.length
        ? ctx.query.cities.map((c) => ({ label: `${c.name}, ${countryName(c.country)}`, country: c.country }))
        : ctx.query.countries.map((c) => ({ label: countryName(c), country: c }))
    ).slice(0, 10);
    if (places.length === 0) return { jobs: [], complete: false, notes: ["Select at least one country to search Jooble."] };

    const raws: RawJob[] = [];
    for (const place of places) {
      const data = obj(
        await ctx.http.json(`https://jooble.org/api/${encodeURIComponent(key)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ keywords: keywords.join(", "), location: place.label, page: "1" }),
        }),
      );
      for (const item of arr(data.jobs)) {
        const r = obj(item);
        raws.push({
          externalId: String(r.id ?? ""),
          title: str(r.title) ?? "",
          company: str(r.company) ?? "",
          sourceUrl: str(r.link),
          applicationUrl: str(r.link),
          isAggregatorLink: true,
          locationText: str(r.location),
          country: place.country,
          employmentType: str(r.type),
          descriptionHtml: str(r.snippet),
          // Jooble only reports when a listing was last updated, which is not a posting date.
          postedAt: null,
          metadata: { description_is_excerpt: true, updated: r.updated ?? null, origin: r.source ?? null, salary_text: r.salary ?? null },
        });
      }
    }
    return { jobs: buildJobs("jooble", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// Remotive (public API). Their terms ask for infrequent polling and a link
// back to the listing, so the interval is long and sourceUrl is always kept.
// ---------------------------------------------------------------------------
export const remotive: JobSourceAdapter = {
  provider: "remotive",
  label: "Remotive (remote jobs)",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const keywords = ctx.query.keywords.slice(0, 2);
    const raws: RawJob[] = [];
    for (const keyword of keywords.length ? keywords : [""]) {
      const params = new URLSearchParams({ limit: "100" });
      if (keyword) params.set("search", keyword);
      const data = obj(await ctx.http.json(`https://remotive.com/api/remote-jobs?${params}`, { minIntervalMs: 5000 }));
      for (const item of arr(data.jobs)) {
        const r = obj(item);
        const scope = str(r.candidate_required_location);
        raws.push({
          externalId: String(r.id ?? ""),
          title: str(r.title) ?? "",
          company: str(r.company_name) ?? "",
          sourceUrl: str(r.url),
          applicationUrl: str(r.url),
          isAggregatorLink: true,
          locationText: scope ? `Remote (${scope})` : "Remote",
          workMode: "remote",
          remoteScope: scope && /worldwide|anywhere|global/i.test(scope) ? "worldwide" : scope,
          employmentType: str(r.job_type),
          descriptionHtml: str(r.description),
          postedAt: r.publication_date ?? null,
          metadata: { category: r.category ?? null, salary_text: r.salary ?? null, attribution: "Remotive" },
        });
      }
    }
    return { jobs: buildJobs("remotive", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// Himalayas (public API, keyword search over remote jobs). Each listing says
// which countries it is open to, so remote roles can be matched to a location.
// ---------------------------------------------------------------------------
const HIMALAYAS_PAGE = 20;
const SALARY_PERIODS: Record<string, string> = { annual: "year", yearly: "year", monthly: "month", weekly: "week", hourly: "hour" };

export const himalayas: JobSourceAdapter = {
  provider: "himalayas",
  label: "Himalayas (remote jobs)",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const keywords = ctx.query.keywords.slice(0, 3);
    if (keywords.length === 0) return { jobs: [], complete: false, notes: ["No role keywords to search for."] };

    const raws: RawJob[] = [];
    const seen = new Set<string>();
    for (const keyword of keywords) {
      for (let page = 1; page <= 2; page++) {
        const params = new URLSearchParams({ q: keyword, page: String(page) });
        const data = obj(await ctx.http.json(`https://himalayas.app/jobs/api/search?${params}`, { minIntervalMs: 2000 }));
        const rows = arr(data.jobs);
        for (const item of rows) {
          const r = obj(item);
          const url = str(r.guid) ?? str(r.applicationLink);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          const countries = arr(r.locationRestrictions).map(String).filter(Boolean);
          const published = num(r.pubDate);
          const hasSalary = num(r.minSalary) !== null || num(r.maxSalary) !== null;
          raws.push({
            externalId: url.replace(/^https?:\/\/himalayas\.app\//, ""),
            title: str(r.title) ?? "",
            company: str(r.companyName) ?? "",
            sourceUrl: url,
            applicationUrl: str(r.applicationLink) ?? url,
            isAggregatorLink: true,
            locationText:
              countries.length === 0
                ? "Remote (Worldwide)"
                : `Remote (${countries.length > 5 ? `${countries.slice(0, 5).join(", ")} and ${countries.length - 5} more` : countries.join(", ")})`,
            workMode: "remote",
            remoteScope: countries.length === 0 ? "worldwide" : countries.join(", "),
            employmentType: str(r.employmentType),
            descriptionHtml: str(r.description) ?? str(r.excerpt),
            // Seconds since the epoch.
            postedAt: published ? new Date(published * 1000).toISOString() : null,
            salaryMin: num(r.minSalary),
            salaryMax: num(r.maxSalary),
            salaryCurrency: hasSalary ? str(r.currency) : null,
            salaryPeriod: hasSalary ? (SALARY_PERIODS[(str(r.salaryPeriod) ?? "").toLowerCase()] ?? null) : null,
            metadata: { seniority: arr(r.seniority).slice(0, 5), attribution: "Himalayas" },
          });
        }
        if (rows.length < HIMALAYAS_PAGE) break;
      }
    }
    return { jobs: buildJobs("himalayas", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// Jobicy (public API, remote jobs). They ask for a credit and a link back to
// the listing, and for infrequent polling.
// ---------------------------------------------------------------------------
export const jobicy: JobSourceAdapter = {
  provider: "jobicy",
  label: "Jobicy (remote jobs)",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const keywords = ctx.query.keywords.slice(0, 2);
    if (keywords.length === 0) return { jobs: [], complete: false, notes: ["No role keywords to search for."] };

    const raws: RawJob[] = [];
    const seen = new Set<string>();
    for (const keyword of keywords) {
      const params = new URLSearchParams({ count: "50", tag: keyword });
      const data = obj(await ctx.http.json(`https://jobicy.com/api/v2/remote-jobs?${params}`, { minIntervalMs: 5000 }));
      for (const item of arr(data.jobs)) {
        const r = obj(item);
        const id = String(r.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const geo = str(r.jobGeo)?.replace(/\s+/g, " ").trim() ?? null;
        const worldwide = !geo || /anywhere|worldwide|global/i.test(geo);
        raws.push({
          externalId: id,
          title: str(r.jobTitle) ?? "",
          company: str(r.companyName) ?? "",
          sourceUrl: str(r.url),
          applicationUrl: str(r.url),
          isAggregatorLink: true,
          locationText: worldwide ? "Remote (Worldwide)" : `Remote (${geo})`,
          workMode: "remote",
          remoteScope: worldwide ? "worldwide" : geo,
          employmentType: arr(r.jobType).map(String).join(" ") || null,
          descriptionHtml: str(r.jobDescription) ?? str(r.jobExcerpt),
          postedAt: r.pubDate ?? null,
          salaryMin: num(r.salaryMin),
          salaryMax: num(r.salaryMax),
          salaryCurrency: str(r.salaryCurrency),
          salaryPeriod: SALARY_PERIODS[(str(r.salaryPeriod) ?? "").toLowerCase()] ?? null,
          metadata: { level: r.jobLevel ?? null, industry: arr(r.jobIndustry).slice(0, 5), attribution: "Jobicy" },
        });
      }
    }
    return { jobs: buildJobs("jobicy", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// Arbeitnow (public job board API, mostly Germany/Europe)
// ---------------------------------------------------------------------------
export const arbeitnow: JobSourceAdapter = {
  provider: "arbeitnow",
  label: "Arbeitnow (Europe)",
  minSyncIntervalMinutes: 180,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const raws: RawJob[] = [];
    for (let page = 1; page <= 3; page++) {
      const data = obj(await ctx.http.json(`https://www.arbeitnow.com/api/job-board-api?page=${page}`));
      const rows = arr(data.data);
      for (const item of rows) {
        const r = obj(item);
        raws.push({
          externalId: str(r.slug) ?? "",
          title: str(r.title) ?? "",
          company: str(r.company_name) ?? "",
          sourceUrl: str(r.url),
          applicationUrl: str(r.url),
          isAggregatorLink: true,
          locationText: str(r.location),
          workMode: r.remote === true ? "remote" : null,
          employmentType: arr(r.job_types).map(String).join(" ") || null,
          descriptionHtml: str(r.description),
          postedAt: r.created_at ?? null,
          metadata: { tags: arr(r.tags).slice(0, 20) },
        });
      }
      if (rows.length === 0 || !obj(data.links).next) break;
    }
    return { jobs: buildJobs("arbeitnow", raws, ctx.now), complete: false };
  },
};
