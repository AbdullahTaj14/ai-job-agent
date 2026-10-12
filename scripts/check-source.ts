import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

import { HttpClient } from "@/lib/jobs/http";
import { getAdapter, parseSourceInput } from "@/lib/jobs/sources";
import { SourceError, type SourceProvider } from "@/lib/jobs/types";

/**
 * Reads one job source and prints a summary, without touching the database.
 * Use it to check that a board URL or feed works before adding it in Settings.
 *
 *   npm run check:source -- https://boards.greenhouse.io/<company>
 *   npm run check:source -- remotive
 */
async function main() {
  const input = process.argv[2];
  const hint = process.argv[3] as SourceProvider | undefined;
  if (!input) {
    console.error("Usage: npm run check:source -- <careers URL | feed name> [greenhouse|lever|ashby]");
    process.exit(1);
  }

  const direct = getAdapter(input);
  const parsed = direct ? { provider: direct.provider, config: {} } : parseSourceInput(input, hint);
  if ("error" in parsed) {
    console.error(parsed.error);
    process.exit(1);
  }
  const adapter = getAdapter(parsed.provider)!;
  const unavailable = adapter.unavailableReason(parsed.config);
  if (unavailable) {
    console.error(`${adapter.label}: ${unavailable}`);
    process.exit(1);
  }

  console.log(`Reading ${adapter.label} ${JSON.stringify(parsed.config)} ...`);
  try {
    const result = await adapter.discoverJobs({
      config: parsed.config,
      syncState: {},
      http: new HttpClient(),
      now: new Date(),
      query: { keywords: (process.env.CHECK_KEYWORDS ?? "software engineer").split(","), countries: [], cities: [], remote: false, maxAgeDays: 30 },
    });
    const jobs = result.jobs;
    const count = (pred: (j: (typeof jobs)[number]) => boolean) => jobs.filter(pred).length;
    console.log(`Jobs returned:            ${jobs.length}${result.complete ? " (complete listing)" : ""}`);
    console.log(`With a posting date:      ${count((j) => j.postedAt !== null)}`);
    console.log(`Country recognised:       ${count((j) => j.country !== null)}`);
    console.log(`City recognised:          ${count((j) => j.city !== null)}`);
    console.log(`With a description:       ${count((j) => Boolean(j.descriptionText))}`);
    console.log(`Apply by form / email / external / unknown: ${["form", "email", "external", "unknown"].map((m) => count((j) => j.applicationMethod === m)).join(" / ")}`);
    for (const note of result.notes ?? []) console.log(`Note: ${note}`);
    for (const job of jobs.slice(0, 3)) {
      console.log(`  - ${job.title} | ${job.company} | ${job.locationText ?? "?"} -> ${job.city ?? "?"}, ${job.country ?? "?"} | posted ${job.postedAt?.slice(0, 10) ?? "unknown"} | ${job.applicationMethod}`);
    }
  } catch (err) {
    if (err instanceof SourceError) {
      console.error(`Source error (${err.kind}${err.retryable ? ", retryable" : ""}): ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
