import { z } from "zod";
import { sha256Short } from "../hash";
import { buildJobs } from "../normalize";
import { decodeEntities } from "../text";
import { SourceError, type DiscoverContext, type DiscoverResult, type JobSourceAdapter, type RawJob } from "../types";

const config = z.object({ url: z.url().max(500) });

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

export type AtsReference =
  | { provider: "greenhouse"; config: { boardToken: string } }
  | { provider: "lever"; config: { site: string; region: "global" | "eu" } }
  | { provider: "ashby"; config: { boardName: string } };

/** Recognises a hosted job board from a URL or from links/embeds inside a careers page. */
export function detectAtsReference(text: string): AtsReference | null {
  const gh =
    text.match(/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([A-Za-z0-9_-]+)/i) ??
    text.match(/greenhouse\.io\/embed\/job_board\/js\?for=([A-Za-z0-9_-]+)/i);
  if (gh && !/^(embed|v1|boards)$/i.test(gh[1])) return { provider: "greenhouse", config: { boardToken: gh[1] } };
  const lv = text.match(/jobs\.(eu\.)?lever\.co\/([A-Za-z0-9._-]+)/i);
  if (lv) return { provider: "lever", config: { site: lv[2], region: lv[1] ? "eu" : "global" } };
  const ab = text.match(/jobs\.ashbyhq\.com\/([A-Za-z0-9._%-]+)/i);
  if (ab) return { provider: "ashby", config: { boardName: decodeURIComponent(ab[1]) } };
  return null;
}

/** Pulls schema.org JobPosting objects out of a page's JSON-LD blocks. The JSON is parsed, never evaluated. */
export function extractJobPostings(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    const o = obj(node);
    if (Object.keys(o).length === 0) return;
    const types = list(o["@type"]).map(String);
    if (types.includes("JobPosting")) out.push(o);
    if (o["@graph"]) visit(o["@graph"]);
    if (types.includes("ItemList")) list(o.itemListElement).forEach((el) => visit(obj(el).item ?? el));
  };
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(match[1].trim()));
    } catch {
      // Malformed structured data is simply ignored.
    }
  }
  return out;
}

function postingToRaw(posting: Record<string, unknown>, pageUrl: string): RawJob {
  const org = obj(posting.hiringOrganization);
  const location = obj(list(posting.jobLocation)[0]);
  const address = obj(location.address);
  const countryValue = address.addressCountry;
  const country = str(countryValue) ?? str(obj(countryValue).name);
  const salary = obj(posting.baseSalary);
  const salaryValue = obj(salary.value);
  const url = str(posting.url) ?? pageUrl;
  const identifier = str(obj(posting.identifier).value) ?? str(posting.identifier);
  const remote = String(posting.jobLocationType ?? "").toUpperCase() === "TELECOMMUTE";
  const contactEmail = str(obj(posting.applicationContact).email);
  const description = str(posting.description) ?? "";

  return {
    externalId: identifier ? `${new URL(pageUrl).host}:${identifier}` : sha256Short(url + (str(posting.title) ?? "")),
    title: decodeEntities(str(posting.title) ?? ""),
    company: decodeEntities(str(org.name) ?? ""),
    companyWebsite: str(org.sameAs) ?? str(org.url),
    sourceUrl: url,
    applicationUrl: url,
    locationText: [str(address.addressLocality), str(address.addressRegion), country].filter(Boolean).join(", ") || null,
    country,
    city: str(address.addressLocality),
    workMode: remote ? "remote" : null,
    employmentType: list(posting.employmentType).map(String).join(" ") || null,
    // An address the employer publishes as the application contact is an explicit application route.
    descriptionHtml: contactEmail ? `${description}\n<p>To apply, send your application to ${contactEmail}</p>` : description,
    postedAt: posting.datePosted ?? null,
    salaryMin: typeof salaryValue.minValue === "number" ? salaryValue.minValue : null,
    salaryMax: typeof salaryValue.maxValue === "number" ? salaryValue.maxValue : null,
    salaryCurrency: str(salary.currency),
    salaryPeriod: str(salaryValue.unitText)?.toLowerCase() ?? null,
    metadata: { page_url: pageUrl, valid_through: posting.validThrough ?? null, direct_apply: posting.directApply ?? null },
  };
}

/**
 * Generic company careers page. It only ever reads one page the user pointed
 * it at, after checking robots.txt, and understands two things: structured
 * JobPosting data, and links to a hosted board it has a proper adapter for.
 */
export function createCareerPageAdapter(
  delegate: (provider: AtsReference["provider"]) => JobSourceAdapter,
): JobSourceAdapter {
  return {
    provider: "career_page",
    label: "Company careers page",
    minSyncIntervalMinutes: 120,
    configSchema: config,
    configKey: (c) => String(c.url ?? "").toLowerCase().replace(/\/+$/, ""),
    unavailableReason: () => null,

    async discoverJobs(ctx: DiscoverContext): Promise<DiscoverResult> {
      const { url } = config.parse(ctx.config);

      const direct = detectAtsReference(url);
      if (direct) {
        const result = await delegate(direct.provider).discoverJobs({ ...ctx, config: direct.config, syncState: {} });
        return { ...result, notes: [`Read through the ${direct.provider} board behind this page.`] };
      }

      const { text: html, headers } = await ctx.http.request(url, {
        respectRobots: true,
        headers: { accept: "text/html" },
      });
      if (!/html/i.test(headers.get("content-type") ?? "text/html")) {
        throw new SourceError("That address did not return a web page.", "invalid_response", false);
      }

      const postings = extractJobPostings(html);
      if (postings.length > 0) {
        const raws = postings.map((p) => postingToRaw(p, url));
        return { jobs: buildJobs("career_page", raws, ctx.now), complete: false };
      }

      const embedded = detectAtsReference(html);
      if (embedded) {
        const result = await delegate(embedded.provider).discoverJobs({ ...ctx, config: embedded.config, syncState: {} });
        return { ...result, notes: [`This page embeds a ${embedded.provider} board; jobs were read from it.`] };
      }

      return {
        jobs: [],
        complete: false,
        notes: [
          "No structured job data or supported job board was found on this page. Paste the direct link to the company's job board instead.",
        ],
      };
    },
  };
}
