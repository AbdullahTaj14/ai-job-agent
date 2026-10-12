import { fold } from "@/lib/locations/data";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
  euro: "€", pound: "£", eacute: "é", egrave: "è", uuml: "ü", ouml: "ö", auml: "ä", szlig: "ß", ccedil: "ç",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/**
 * Converts posting HTML to readable text. Scripts and styles are dropped
 * entirely: nothing from a job listing is ever executed or rendered as HTML.
 */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  let s = html;
  // Some APIs return entity-escaped HTML.
  if (!/<[a-z][\s\S]*>/i.test(s) && /&lt;[a-z]/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<(script|style|noscript|iframe|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<(br|hr)\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|h[1-6]|ul|ol|tr|table|blockquote)>/gi, "\n\n")
    // Some sources separate paragraphs with a bare <p> and never close it.
    .replace(/<(p|h[1-6])\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(s)
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const COMPANY_SUFFIX =
  /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|gmbh|ag|plc|corp|corporation|co|company|pte|pvt|private|sa|s\.a|bv|b\.v|nv|oy|ab|as|srl|sarl|fz-?llc|fze|fzco|dmcc|holdings?|group|technologies|technology)\b\.?/gi;

export function normalizeCompany(name: string): string {
  const base = fold(name).replace(/&/g, " and ");
  const stripped = base.replace(COMPANY_SUFFIX, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return stripped || base.replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

export function normalizeTitle(title: string): string {
  return fold(title)
    .replace(/\((?:m\/f\/d|m\/w\/d|f\/m\/d|w\/m\/d|all genders|remote|hybrid|on-?site|contract|full[- ]time|part[- ]time)[^)]*\)/g, " ")
    .replace(/\s[-–|]\s(remote|hybrid|on-?site|contract).*$/g, " ")
    .replace(/\bsr\b/g, "senior")
    .replace(/\bjr\b/g, "junior")
    .replace(/\b(m\/f\/d|m\/w\/d|f\/m\/x)\b/g, " ")
    .replace(/[^a-z0-9+#. ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const TRACKING_PARAM = /^(utm_|gh_src|gh_jid_src|lever-source|lever-origin|source|src|ref|referrer|trk|fbclid|gclid|mc_|_hs)/i;

/** Stable form of a URL for comparing postings across sources. Returns null for unusable URLs. */
export function canonicalizeUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.protocol = "https:";
    url.hash = "";
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
    return url.toString().replace(/\?$/, "");
  } catch {
    return null;
  }
}

export function dedupeKey(job: { company: string; title: string; city: string | null; country: string | null; workMode: string | null }): string {
  const place = job.city ? fold(job.city) : job.country ? job.country.toLowerCase() : job.workMode === "remote" ? "remote" : "unknown";
  return `${normalizeCompany(job.company)}|${normalizeTitle(job.title)}|${place}`;
}

const TITLE_STOP = new Set(["and", "of", "the", "for", "a", "an", "to", "in", "at", "with", "ii", "iii", "i", "iv"]);

export function titleTokens(title: string): Set<string> {
  return new Set(
    normalizeTitle(title)
      .split(" ")
      .filter((t) => t.length > 1 && !TITLE_STOP.has(t)),
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

export const titleSimilarity = (a: string, b: string): number => jaccard(titleTokens(a), titleTokens(b));

export function normalizeEmploymentType(raw: string | null | undefined): string | null {
  const s = fold(raw ?? "").replace(/[_-]/g, " ");
  if (!s) return null;
  if (/intern/.test(s)) return "internship";
  if (/contract|freelance|temporary|temp\b|fixed term/.test(s)) return "contract";
  if (/part ?time/.test(s)) return "part_time";
  if (/full ?time|permanent|regular/.test(s)) return "full_time";
  return null;
}

export type SeniorityLevel = "intern" | "junior" | "mid" | "senior" | "lead" | "executive";

export function inferSeniority(title: string): SeniorityLevel | null {
  const t = ` ${normalizeTitle(title)} `;
  if (/ (intern|internship|trainee|working student|werkstudent) /.test(t)) return "intern";
  if (/ (chief|cto|ceo|cfo|vp|vice president|head of|director) /.test(t)) return "executive";
  if (/ (lead|principal|staff|architect|manager|team lead) /.test(t)) return "lead";
  if (/ (senior|expert) /.test(t)) return "senior";
  if (/ (junior|graduate|entry level|entry|associate) /.test(t)) return "junior";
  if (/ (mid|intermediate|mid-level) /.test(t)) return "mid";
  return null;
}
