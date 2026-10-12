import { chromium } from "playwright";
import { runForm } from "@/lib/forms/runner";
import { HttpClient } from "@/lib/jobs/http";
import { profileFacts, emptyProfile } from "@/lib/resume/schema";

/**
 * Opens one application page and reports which fields it asks for.
 * Read-only: it runs in preflight mode, which never fills in or submits a form.
 *
 *   npm run check:form -- https://job-boards.greenhouse.io/<company>/jobs/<id>
 */
async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error("Usage: npm run check:form -- <application page URL>");
    process.exit(1);
  }
  const http = new HttpClient();
  const browser = await chromium.launch({ headless: true });
  try {
    const result = await runForm(
      // An empty profile, so every field shows up as "needs an answer" and nothing personal is involved.
      { url, mode: "preflight", facts: profileFacts(emptyProfile()), answers: [], coverLetter: null, hasResume: true, resumePath: null, strictCaptcha: false },
      { browser, robotsAllowed: (u) => http.isAllowedByRobots(u) },
    );
    console.log(`Result: ${result.status} (steps seen: ${result.steps})`);
    for (const b of result.blockers) console.log(`Blocker: ${b}`);
    console.log(`Fields found: ${result.mapping.length}`);
    for (const f of result.mapping) {
      console.log(`  ${f.required ? "*" : " "} [${f.type.padEnd(8)}] ${String(f.kind).padEnd(20)} ${f.label.slice(0, 70)}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
