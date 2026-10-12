import { classifyApplication, type ApplicationMethodInfo } from "./classify";
import { assertPublicHttpUrl, type HttpClient } from "./http";
import { SourceError } from "./types";

/**
 * A job-board listing says "apply" but links back to the board. This follows
 * the board's own apply link to the page the employer takes applications on.
 * It only reads where the link leads: it never guesses an address, and it
 * stops where a board's robots rules or access checks say no.
 */

/** Pages on these hosts are listings, never the employer's application page. */
const BOARD_HOSTS = /(^|\.)(arbeitnow\.[a-z.]+|himalayas\.app|remotive\.(com|io)|jobicy\.com|jobi\.cy|rossaus\.com|ycombinator\.com|adzuna\.[a-z.]+|jooble\.org)$/;

/** The apply link each board publishes for a listing, for the boards that allow automated tools to follow it. */
const APPLY_LINKS: Record<string, (listing: URL) => string | null> = {
  arbeitnow: (listing) => (/(^|\.)arbeitnow\.[a-z.]+$/.test(listing.hostname) ? `${listing.origin}${listing.pathname.replace(/\/+$/, "")}/apply` : null),
};

export type ResolvedRoute =
  | { outcome: "resolved"; route: ApplicationMethodInfo & { applicationUrl: string } }
  | { outcome: "unavailable"; reason: string };

const unavailable = (reason: string): ResolvedRoute => ({ outcome: "unavailable", reason });

export const canResolveRoute = (source: string): boolean => source in APPLY_LINKS;

export async function resolveApplicationRoute(
  job: { source: string; source_url: string | null; description_text: string | null },
  http: HttpClient,
): Promise<ResolvedRoute> {
  const rule = APPLY_LINKS[job.source];
  if (!rule) return unavailable("This job board does not show automated tools where the employer takes applications. Open the posting to apply there.");

  let link: string | null = null;
  try {
    link = job.source_url ? rule(assertPublicHttpUrl(job.source_url)) : null;
  } catch {
    link = null;
  }
  if (!link) return unavailable("The listing has no apply link to follow.");

  let landed: URL;
  try {
    const res = await http.request(link, { respectRobots: true });
    landed = assertPublicHttpUrl(res.url);
  } catch (err) {
    if (!(err instanceof SourceError)) throw err;
    return unavailable(err.kind === "not_found" ? "The listing is no longer on the job board." : `The apply link could not be followed: ${err.message}`);
  }
  if (BOARD_HOSTS.test(landed.hostname.toLowerCase())) return unavailable("The apply link did not lead to the employer's own page.");

  landed.hash = "";
  const route = classifyApplication({ description: job.description_text, applicationUrl: landed.toString(), isAggregatorLink: false });
  return { outcome: "resolved", route: { ...route, applicationUrl: landed.toString() } };
}
