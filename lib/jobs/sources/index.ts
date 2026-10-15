import type { JobSourceAdapter, SourceProvider } from "../types";
import { ashby, greenhouse, lever } from "./ats";
import { createCareerPageAdapter, detectAtsReference } from "./career-page";
import { remoteok, themuse, weworkremotely, workingnomads } from "./boards";
import { adzuna, arbeitnow, himalayas, jobicy, jooble, remotive } from "./feeds";
import { hnHiring } from "./hn-hiring";

const ats = { greenhouse, lever, ashby } as const;

const registry: Record<SourceProvider, JobSourceAdapter> = {
  greenhouse,
  lever,
  ashby,
  adzuna,
  jooble,
  remotive,
  arbeitnow,
  himalayas,
  jobicy,
  hn_hiring: hnHiring,
  remoteok,
  weworkremotely,
  workingnomads,
  themuse,
  career_page: createCareerPageAdapter((provider) => ats[provider]),
};

export function getAdapter(provider: string): JobSourceAdapter | null {
  return (registry as Record<string, JobSourceAdapter>)[provider] ?? null;
}

export function listAdapters(): JobSourceAdapter[] {
  return Object.values(registry);
}

/**
 * Sources that need no per-company setup: one toggle each. Every account
 * starts with these switched on (see migration 0006).
 */
export const GLOBAL_PROVIDERS: SourceProvider[] = [
  "himalayas",
  "hn_hiring",
  "remoteok",
  "weworkremotely",
  "workingnomads",
  "remotive",
  "jobicy",
  "themuse",
  "arbeitnow",
  "adzuna",
  "jooble",
];

/**
 * Turns whatever the user pasted (a board URL, a careers page, or a bare
 * identifier) into a provider + config, without making any request.
 */
export function parseSourceInput(
  input: string,
  hint?: SourceProvider,
): { provider: SourceProvider; config: Record<string, unknown> } | { error: string } {
  const value = input.trim();
  if (!value) return { error: "Enter a careers page URL or a board identifier." };

  if (/^https?:\/\//i.test(value)) {
    const ref = detectAtsReference(value);
    if (ref) return ref;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:") return { error: "Use an https:// address." };
      return { provider: "career_page", config: { url: url.toString() } };
    } catch {
      return { error: "That is not a valid URL." };
    }
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)) {
    return { error: "Paste the full careers page URL, or the board identifier on its own." };
  }
  switch (hint) {
    case "greenhouse":
      return { provider: "greenhouse", config: { boardToken: value } };
    case "lever":
      return { provider: "lever", config: { site: value, region: "global" } };
    case "ashby":
      return { provider: "ashby", config: { boardName: value } };
    default:
      return { error: "Choose which job board this identifier belongs to, or paste the full URL." };
  }
}
