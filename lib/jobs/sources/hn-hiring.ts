import { z } from "zod";
import { parseLocation } from "@/lib/locations/normalize";
import { buildJobs } from "../normalize";
import { decodeEntities, htmlToText } from "../text";
import type { JobSourceAdapter, RawJob } from "../types";

/**
 * Hacker News "Ask HN: Who is hiring?" (monthly thread, read through the
 * public HN Search API). Each top-level comment is one employer's posting,
 * written by someone at the company, and many give an address to apply to.
 *
 * Postings follow a loose convention for the first line:
 *   Company | Role(s) | Location | REMOTE/ONSITE | salary, visa, ...
 * Only what that line actually states is used. A comment that does not start
 * with a recognisable company is skipped, not guessed at.
 */

const API = "https://hn.algolia.com/api/v1";
const empty = z.object({}).passthrough();

const ROLE =
  /\b(engineers?|developers?|designers?|scientists?|architects?|programmers?|devops|sre|researchers?|analysts?|managers?|lead|head of|director|founding|full[- ]?stack|front[- ]?end|back[- ]?end|interns?|internship|marketing|sales|recruiter|writer|qa|swe|cto)\b/i;
const WORK_MODE = /\b(remote|on-?site|hybrid|in[- ]office|in[- ]person)\b/i;
const NOT_A_PLACE = /[$€£]|\d{2,}|https?:|\b(full[- ]time|part[- ]time|contract|visa|equity|salary|series [a-e]|yc [swf]\d|seed|bootstrapped|profitable)\b/i;
const APPLY_LINK = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|\/(jobs?|careers?|apply|join|positions?|openings?|hiring|work-with-us)(\/|$|\?|#)/i;

export type HiringComment = { id: number | string; created_at?: string | null; text?: string | null };

export function parseHiringComment(comment: HiringComment): RawJob | null {
  const html = comment.text ?? "";
  if (!html.trim()) return null;

  // The first paragraph is the header line.
  const header = htmlToText(html.split(/<p>/i)[0]).replace(/\s+/g, " ").trim();
  if (!header || header.length > 400) return null;
  const parts = (header.includes("|") ? header.split("|") : header.split(/\s+[—–-]\s+/)).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  // "Acme (YC W21) (https://acme.com)" -> "Acme"; whatever was in brackets may still be a location.
  const bracketed = [...parts[0].matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim());
  const company = parts[0].replace(/\([^)]*\)/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  if (!company || company.length > 80 || ROLE.test(company)) return null;

  const rest = parts.slice(1);
  const title = rest.find((p) => ROLE.test(p) && p.length <= 200)?.slice(0, 140) ?? `Open roles at ${company}`;
  // A segment counts as a location only if it names a work mode or a place the location parser recognises;
  // the header also carries tech stacks and perks, which must not be read as cities.
  const places = [...rest, ...bracketed]
    .filter((p) => p !== title && p.length <= 60 && !NOT_A_PLACE.test(p))
    .filter((p) => WORK_MODE.test(p) || Boolean(parseLocation(p.replace(/\b(time ?zones?|hours|only|based)\b/gi, " ")).country))
    .map((p) => p.replace(/\b(time ?zones?|hours)\b/gi, " ").replace(/\s+/g, " ").trim());
  const mode = header.match(/\bremote\b/i) && !/\b(no|not|non)[- ]remote\b/i.test(header) ? "remote" : /\bhybrid\b/i.test(header) ? "hybrid" : /\b(on-?site|in[- ]office|in[- ]person)\b/i.test(header) ? "onsite" : null;

  const links = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/gi)].map((m) => decodeEntities(m[1]));
  const applicationUrl = links.find((l) => APPLY_LINK.test(l)) ?? null;
  const website = links.find((l) => {
    try {
      return new URL(l).pathname.replace(/\/$/, "") === "";
    } catch {
      return false;
    }
  });

  const url = `https://news.ycombinator.com/item?id=${comment.id}`;
  return {
    externalId: String(comment.id),
    title,
    company,
    companyWebsite: website ?? null,
    sourceUrl: url,
    applicationUrl,
    // Without the employer's own application link, the only link is the thread itself.
    isAggregatorLink: !applicationUrl,
    directPosting: true,
    locationText: places.slice(0, 3).join(", ") || null,
    workMode: mode,
    descriptionHtml: html,
    postedAt: comment.created_at ?? null,
    metadata: { header, attribution: "Hacker News" },
  };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const hnHiring: JobSourceAdapter = {
  provider: "hn_hiring",
  label: "Hacker News: Who is hiring",
  minSyncIntervalMinutes: 360,
  configSchema: empty,
  configKey: () => "",
  unavailableReason: () => null,

  async discoverJobs(ctx) {
    const found = obj(await ctx.http.json(`${API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=12`));
    const cutoff = ctx.now.getTime() - ((ctx.query.maxAgeDays ?? 45) + 31) * 86_400_000;
    const threads = arr(found.hits)
      .map(obj)
      .filter((h) => /who is hiring/i.test(String(h.title ?? "")) && new Date(String(h.created_at ?? 0)).getTime() >= cutoff)
      .slice(0, 2);
    if (threads.length === 0) return { jobs: [], complete: false, notes: ["No recent hiring thread was found."] };

    const raws: RawJob[] = [];
    for (const thread of threads) {
      const item = obj(await ctx.http.json(`${API}/items/${encodeURIComponent(String(thread.objectID))}`, { timeoutMs: 90_000 }));
      for (const child of arr(item.children)) {
        const raw = parseHiringComment(child as HiringComment);
        if (raw) raws.push(raw);
      }
    }
    return { jobs: buildJobs("hn_hiring", raws, ctx.now), complete: false };
  },
};
