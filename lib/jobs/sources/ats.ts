import { z } from "zod";
import { buildJobs } from "../normalize";
import { SourceError, type DiscoverContext, type DiscoverResult, type JobSourceAdapter, type RawJob } from "../types";

const slug = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use the identifier from the careers URL");

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const titleFromSlug = (s: string) => s.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function mapWorkplace(value: unknown): "remote" | "hybrid" | "onsite" | null {
  const v = String(value ?? "").toLowerCase();
  if (v.includes("remote")) return "remote";
  if (v.includes("hybrid")) return "hybrid";
  if (v.includes("site") || v.includes("office")) return "onsite";
  return null;
}

// ---------------------------------------------------------------------------
// Greenhouse Job Board API (public, documented): boards-api.greenhouse.io
// ---------------------------------------------------------------------------
const greenhouseConfig = z.object({ boardToken: slug });

export const greenhouse: JobSourceAdapter = {
  provider: "greenhouse",
  label: "Greenhouse job board",
  minSyncIntervalMinutes: 30,
  configSchema: greenhouseConfig,
  configKey: (c) => String(c.boardToken ?? "").toLowerCase(),
  unavailableReason: () => null,

  async getCompanyDetails(ctx) {
    const { boardToken } = greenhouseConfig.parse(ctx.config);
    const board = obj(await ctx.http.json(`https://boards-api.greenhouse.io/v1/boards/${boardToken}`));
    return { name: str(board.name) ?? titleFromSlug(boardToken), website: null };
  },

  async discoverJobs(ctx: DiscoverContext): Promise<DiscoverResult> {
    const { boardToken } = greenhouseConfig.parse(ctx.config);
    let company = str(ctx.syncState.companyName);
    if (!company) {
      company = (await this.getCompanyDetails!(ctx))?.name ?? titleFromSlug(boardToken);
    }
    // Large boards return every description in one response, which can take a while.
    const data = obj(await ctx.http.json(`https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs?content=true`, { timeoutMs: 90_000 }));
    if (!Array.isArray(data.jobs)) {
      throw new SourceError("Greenhouse returned an unexpected response.", "invalid_response", false);
    }
    const raws: RawJob[] = arr(data.jobs).map((item) => {
      const j = obj(item);
      return {
        externalId: `${boardToken}:${String(j.id ?? "")}`,
        title: str(j.title) ?? "",
        company: str(j.company_name) ?? company!,
        sourceUrl: str(j.absolute_url),
        applicationUrl: str(j.absolute_url),
        locationText: str(obj(j.location).name),
        descriptionHtml: str(j.content),
        // updated_at changes on every edit, so it is not a posting date.
        postedAt: j.first_published ?? null,
        metadata: {
          board_token: boardToken,
          greenhouse_job_id: j.id ?? null,
          updated_at: j.updated_at ?? null,
          departments: arr(j.departments).map((d) => obj(d).name).filter(Boolean),
        },
      };
    });
    return { jobs: buildJobs("greenhouse", raws, ctx.now), complete: true, syncState: { companyName: company } };
  },
};

// ---------------------------------------------------------------------------
// Lever Postings API (public, documented): api.lever.co/v0/postings/{site}
// ---------------------------------------------------------------------------
const leverConfig = z.object({
  site: slug,
  region: z.enum(["global", "eu"]).default("global"),
  companyName: z.string().trim().max(120).optional(),
});

export const lever: JobSourceAdapter = {
  provider: "lever",
  label: "Lever job site",
  minSyncIntervalMinutes: 30,
  configSchema: leverConfig,
  configKey: (c) => `${String(c.region ?? "global")}:${String(c.site ?? "").toLowerCase()}`,
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const { site, region, companyName } = leverConfig.parse(ctx.config);
    const host = region === "eu" ? "api.eu.lever.co" : "api.lever.co";
    const data = await ctx.http.json(`https://${host}/v0/postings/${site}?mode=json`);
    if (!Array.isArray(data)) {
      throw new SourceError("Lever returned an unexpected response.", "invalid_response", false);
    }
    const company = companyName || titleFromSlug(site);
    const raws: RawJob[] = data.map((item) => {
      const p = obj(item);
      const categories = obj(p.categories);
      const salary = obj(p.salaryRange);
      const lists = arr(p.lists)
        .map((l) => `<h3>${String(obj(l).text ?? "")}</h3><ul>${String(obj(l).content ?? "")}</ul>`)
        .join("\n");
      return {
        externalId: `${site}:${String(p.id ?? "")}`,
        title: str(p.text) ?? "",
        company,
        sourceUrl: str(p.hostedUrl),
        applicationUrl: str(p.applyUrl) ?? str(p.hostedUrl),
        locationText: str(categories.location),
        country: str(p.country),
        workMode: mapWorkplace(p.workplaceType),
        employmentType: str(categories.commitment),
        descriptionHtml: [str(p.description) ?? "", lists, str(p.additional) ?? ""].join("\n"),
        postedAt: p.createdAt ?? null,
        salaryMin: typeof salary.min === "number" ? salary.min : null,
        salaryMax: typeof salary.max === "number" ? salary.max : null,
        salaryCurrency: str(salary.currency),
        salaryPeriod: str(salary.interval),
        metadata: { site, lever_posting_id: p.id ?? null, team: categories.team ?? null },
      };
    });
    return { jobs: buildJobs("lever", raws, ctx.now), complete: true };
  },
};

// ---------------------------------------------------------------------------
// Ashby public job posting API (documented): api.ashbyhq.com/posting-api/job-board/{name}
// ---------------------------------------------------------------------------
const ashbyConfig = z.object({ boardName: slug, companyName: z.string().trim().max(120).optional() });

export const ashby: JobSourceAdapter = {
  provider: "ashby",
  label: "Ashby job board",
  minSyncIntervalMinutes: 30,
  configSchema: ashbyConfig,
  configKey: (c) => String(c.boardName ?? "").toLowerCase(),
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const { boardName, companyName } = ashbyConfig.parse(ctx.config);
    const data = obj(
      await ctx.http.json(
        `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(boardName)}?includeCompensation=true`,
      ),
    );
    if (!Array.isArray(data.jobs)) {
      throw new SourceError("Ashby returned an unexpected response.", "invalid_response", false);
    }
    const company = companyName || titleFromSlug(boardName);
    const raws: RawJob[] = arr(data.jobs)
      .map(obj)
      .filter((j) => j.isListed !== false)
      .map((j) => {
        const address = obj(obj(j.address).postalAddress);
        return {
          externalId: `${boardName}:${String(j.id ?? "")}`,
          title: str(j.title) ?? "",
          company,
          sourceUrl: str(j.jobUrl),
          applicationUrl: str(j.applyUrl) ?? str(j.jobUrl),
          locationText: str(j.location),
          country: str(address.addressCountry),
          city: str(address.addressLocality),
          workMode: j.isRemote === true ? "remote" : mapWorkplace(j.workplaceType),
          employmentType: str(j.employmentType),
          descriptionHtml: str(j.descriptionHtml),
          descriptionText: str(j.descriptionPlain),
          postedAt: j.publishedAt ?? null,
          metadata: { board_name: boardName, ashby_job_id: j.id ?? null, department: j.department ?? null },
        };
      });
    return { jobs: buildJobs("ashby", raws, ctx.now), complete: true };
  },
};
