import { z } from "zod";
import { buildJobs } from "../normalize";
import { decodeEntities } from "../text";
import type { JobSourceAdapter, RawJob } from "../types";

/**
 * More public job boards, each read through the feed or API it publishes for
 * this purpose. All of them link to the listing on their own site, which is
 * what their terms ask for, so every job keeps that link as its source.
 */

const empty = z.object({}).passthrough();
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

const WORLDWIDE = /^(remote|global|worldwide|anywhere( in the world)?|earth)$/i;

/** "Remote (USA Only)" etc. A scope of "anywhere" is recorded as worldwide. */
function remoteLocation(scope: string | null): { locationText: string; remoteScope: string } {
  if (!scope || WORLDWIDE.test(scope)) return { locationText: "Remote (Worldwide)", remoteScope: "worldwide" };
  return { locationText: `Remote (${scope})`, remoteScope: scope };
}

/** Single-word topic tags from role titles and skills: "Frontend Developer" -> "frontend", "React.js" -> "react". */
export function topicTags(keywords: string[], max: number): string[] {
  const tags: string[] = [];
  for (const keyword of keywords) {
    const tag = keyword
      .toLowerCase()
      .replace(/\.js\b/g, "")
      .replace(/\b(senior|junior|lead|staff|principal|developer|engineer|engineering|programmer|specialist|expert)\b/g, "")
      .replace(/[^a-z0-9+#]+/g, " ")
      .trim()
      .split(" ")[0];
    if (tag && tag.length >= 3 && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= max) break;
  }
  return tags;
}

// ---------------------------------------------------------------------------
// Remote OK (public API). Terms: link back to the listing and name Remote OK
// as the source. The first element of every response is that notice.
// ---------------------------------------------------------------------------
export const remoteok: JobSourceAdapter = {
  provider: "remoteok",
  label: "Remote OK (remote jobs)",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const urls = ["https://remoteok.com/api", ...topicTags(ctx.query.keywords, 3).map((t) => `https://remoteok.com/api?tag=${encodeURIComponent(t)}`)];
    const raws: RawJob[] = [];
    for (const url of urls) {
      for (const item of arr(await ctx.http.json(url, { minIntervalMs: 3000 }))) {
        const r = obj(item);
        const id = r.id === undefined || r.id === null ? null : String(r.id);
        const link = str(r.url);
        if (!id || !link || !str(r.position)) continue;
        const min = positive(r.salary_min);
        const max = positive(r.salary_max);
        raws.push({
          externalId: id,
          title: str(r.position) ?? "",
          company: str(r.company) ?? "",
          sourceUrl: link,
          applicationUrl: link,
          isAggregatorLink: true,
          ...remoteLocation(str(r.location)),
          workMode: "remote",
          descriptionHtml: str(r.description),
          postedAt: r.date ?? null,
          salaryMin: min,
          salaryMax: max,
          // Remote OK states pay as yearly US dollars.
          salaryCurrency: min || max ? "USD" : null,
          salaryPeriod: min || max ? "year" : null,
          metadata: { tags: arr(r.tags).map(String).slice(0, 15), attribution: "Remote OK" },
        });
      }
    }
    return { jobs: buildJobs("remoteok", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// We Work Remotely (public RSS feed of every category's newest listings)
// ---------------------------------------------------------------------------
const tag = (xml: string, name: string): string | null => {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  if (!match) return null;
  return str(decodeEntities(match[1].replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, "$1")));
};

export function parseWeWorkRemotely(xml: string): RawJob[] {
  const raws: RawJob[] = [];
  for (const item of xml.split("<item>").slice(1)) {
    const link = tag(item, "link") ?? tag(item, "guid");
    const heading = tag(item, "title");
    if (!link || !heading) continue;
    // Titles read "Company: Role".
    const split = heading.indexOf(": ");
    const company = split > 0 ? heading.slice(0, split) : "";
    const title = split > 0 ? heading.slice(split + 2) : heading;
    const region = tag(item, "region");
    const country = tag(item, "country");
    const scope = [region, country].filter(Boolean).join(", ") || null;
    // The description arrives entity-encoded; decoding it once more gives the HTML.
    const description = tag(item, "description");
    raws.push({
      externalId: link.replace(/^https?:\/\/(www\.)?weworkremotely\.com\//, ""),
      title,
      company,
      sourceUrl: link,
      applicationUrl: link,
      isAggregatorLink: true,
      ...remoteLocation(region && /anywhere in the world/i.test(region) ? null : scope),
      workMode: "remote",
      employmentType: tag(item, "type"),
      descriptionHtml: description ? decodeEntities(description) : null,
      postedAt: tag(item, "pubDate"),
      metadata: { category: tag(item, "category"), attribution: "We Work Remotely" },
    });
  }
  return raws;
}

export const weworkremotely: JobSourceAdapter = {
  provider: "weworkremotely",
  label: "We Work Remotely (remote jobs)",
  minSyncIntervalMinutes: 180,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const { text } = await ctx.http.request("https://weworkremotely.com/remote-jobs.rss", { respectRobots: true });
    return { jobs: buildJobs("weworkremotely", parseWeWorkRemotely(text), ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// Working Nomads (public API of their newest remote listings)
// ---------------------------------------------------------------------------
export const workingnomads: JobSourceAdapter = {
  provider: "workingnomads",
  label: "Working Nomads (remote jobs)",
  minSyncIntervalMinutes: 180,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const raws: RawJob[] = [];
    for (const item of arr(await ctx.http.json("https://www.workingnomads.com/api/exposed_jobs/"))) {
      const r = obj(item);
      const link = str(r.url);
      if (!link || !str(r.title)) continue;
      raws.push({
        externalId: link.match(/\/(\d+)\/?$/)?.[1] ?? link,
        title: str(r.title) ?? "",
        company: str(r.company_name) ?? "",
        sourceUrl: link,
        applicationUrl: link,
        isAggregatorLink: true,
        ...remoteLocation(str(r.location)?.replace(/[,\s]+$/, "") ?? null),
        workMode: "remote",
        descriptionHtml: str(r.description),
        postedAt: r.pub_date ?? null,
        metadata: { category: str(r.category_name), tags: (str(r.tags) ?? "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 15), attribution: "Working Nomads" },
      });
    }
    return { jobs: buildJobs("workingnomads", raws, ctx.now), complete: false };
  },
};

// ---------------------------------------------------------------------------
// The Muse (public API; 500 requests an hour without a key). It has no
// keyword search, only fixed categories, so the categories are chosen from
// the role titles. Mostly US employers, on-site and remote.
// ---------------------------------------------------------------------------
const MUSE_CATEGORIES: [RegExp, string][] = [
  [/develop|engineer|software|programm|front.?end|back.?end|full.?stack|web|mobile|devops|shopify|react|javascript|typescript|python|java\b|qa\b|test/i, "Software Engineering"],
  [/data|analyst|analytics|scien|machine learning|\bml\b|\bai\b|\bbi\b/i, "Data and Analytics"],
  [/design|\bux\b|\bui\b|product designer|graphic/i, "Design and UX"],
  [/product manager|product owner/i, "Product Management"],
  [/\bit\b|system admin|sysadmin|network|support engineer|helpdesk|help desk/i, "Computer and IT"],
  [/sales|account executive|business development/i, "Sales"],
  [/customer (service|support|success)/i, "Customer Service"],
  [/account(ant|ing)|finance|financial/i, "Accounting and Finance"],
];
const MUSE_PAGES = 5;
const MUSE_REMOTE = "Flexible / Remote";

export function museCategories(keywords: string[]): string[] {
  const found: string[] = [];
  for (const keyword of keywords) {
    const category = MUSE_CATEGORIES.find(([pattern]) => pattern.test(keyword))?.[1];
    if (category && !found.includes(category)) found.push(category);
  }
  return found.slice(0, 2);
}

export const themuse: JobSourceAdapter = {
  provider: "themuse",
  label: "The Muse",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const categories = museCategories(ctx.query.keywords);
    if (categories.length === 0) return { jobs: [], complete: false, notes: ["None of your role titles fits one of The Muse's job categories."] };

    const raws: RawJob[] = [];
    for (const category of categories) {
      // Remote listings first, then everything in the category.
      for (const location of [MUSE_REMOTE, null]) {
        for (let page = 1; page <= (location ? 2 : MUSE_PAGES); page++) {
          const params = new URLSearchParams({ category, page: String(page) });
          if (location) params.set("location", location);
          const data = obj(await ctx.http.json(`https://www.themuse.com/api/public/jobs?${params}`, { minIntervalMs: 1500 }));
          const rows = arr(data.results);
          for (const item of rows) {
            const r = obj(item);
            const link = str(obj(r.refs).landing_page);
            if (!link || !str(r.name)) continue;
            const places = arr(r.locations).map((l) => str(obj(l).name)).filter((l): l is string => Boolean(l));
            const remote = places.some((p) => p === MUSE_REMOTE);
            const onSite = places.filter((p) => p !== MUSE_REMOTE);
            raws.push({
              externalId: String(r.id ?? link),
              title: str(r.name) ?? "",
              company: str(obj(r.company).name) ?? "",
              sourceUrl: link,
              applicationUrl: link,
              isAggregatorLink: true,
              // Only the places themselves: extra words such as "or remote" read as a US state code ("OR").
              locationText: onSite.length ? onSite.slice(0, 3).join("; ") : remote ? "Remote" : null,
              workMode: remote && onSite.length === 0 ? "remote" : null,
              descriptionHtml: str(r.contents),
              postedAt: r.publication_date ?? null,
              metadata: { levels: arr(r.levels).map((l) => str(obj(l).name)).filter(Boolean), category, remote_option: remote && onSite.length > 0, attribution: "The Muse" },
            });
          }
          if (rows.length === 0 || page >= Number(data.page_count ?? 0)) break;
        }
      }
    }
    return { jobs: buildJobs("themuse", raws, ctx.now), complete: false };
  },
};
