import { describe, expect, it } from "vitest";
import { classifyApplication, detectAts, extractContactEmail } from "@/lib/jobs/classify";
import { matchesDateRange, parsePostedAt, resolveDateRange, startOfLocalDay } from "@/lib/jobs/dates";
import { HttpClient, assertPublicHttpUrl } from "@/lib/jobs/http";
import { jobColumns, planIngest, withoutRoute, type StoredJobRef } from "@/lib/jobs/ingest";
import { buildJob } from "@/lib/jobs/normalize";
import { resolveApplicationRoute } from "@/lib/jobs/resolve-apply";
import { museCategories, parseWeWorkRemotely, remoteok, topicTags } from "@/lib/jobs/sources/boards";
import { getAdapter, parseSourceInput } from "@/lib/jobs/sources";
import { detectAtsReference, extractJobPostings } from "@/lib/jobs/sources/career-page";
import { parseHiringComment } from "@/lib/jobs/sources/hn-hiring";
import { canonicalizeUrl, dedupeKey, htmlToText, normalizeCompany, titleSimilarity } from "@/lib/jobs/text";
import { SourceError, type DiscoverContext, type NormalizedJob } from "@/lib/jobs/types";
import { matchesLocation, parseLocation } from "@/lib/locations/normalize";
import { countryOfUniqueCity } from "@/lib/locations/resolve-city";

const NOW = new Date("2026-10-11T12:00:00Z");

/** A fetch that serves canned responses and records what was requested. */
function fakeFetch(routes: Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: string[] = [];
  const impl = async (input: string) => {
    calls.push(input);
    const key = Object.keys(routes).find((k) => input.startsWith(k));
    if (!key) return new Response("not found", { status: 404 });
    const route = routes[key];
    const body = typeof route.body === "string" ? route.body : JSON.stringify(route.body);
    return new Response(body, { status: route.status ?? 200, headers: route.headers });
  };
  return { impl, calls };
}

const client = (routes: Parameters<typeof fakeFetch>[0]) => {
  const { impl, calls } = fakeFetch(routes);
  return { http: new HttpClient({ fetch: impl, minIntervalMs: 0, sleep: async () => {} }), calls };
};

const ctx = (http: HttpClient, config: Record<string, unknown>, query: Partial<DiscoverContext["query"]> = {}): DiscoverContext => ({
  config,
  syncState: {},
  http,
  now: NOW,
  query: { keywords: ["Software Engineer"], countries: ["AE"], cities: [], remote: false, maxAgeDays: 30, ...query },
});

describe("source adapters normalise into one schema", () => {
  it("reads a Greenhouse board", async () => {
    const { http } = client({
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs": {
        body: {
          jobs: [
            {
              id: 4011,
              title: "Senior Backend Engineer",
              absolute_url: "https://boards.greenhouse.io/acme/jobs/4011?gh_src=abc",
              location: { name: "Dubai, United Arab Emirates" },
              content: "&lt;p&gt;We need &lt;strong&gt;Node.js&lt;/strong&gt; experience.&lt;/p&gt;",
              first_published: "2026-10-05T09:00:00-04:00",
              updated_at: "2026-10-10T09:00:00-04:00",
            },
            { id: 4012, title: "Designer", absolute_url: "https://boards.greenhouse.io/acme/jobs/4012", location: { name: "Remote" }, content: "" },
          ],
        },
      },
      "https://boards-api.greenhouse.io/v1/boards/acme": { body: { name: "Acme Robotics" } },
    });
    const result = await getAdapter("greenhouse")!.discoverJobs(ctx(http, { boardToken: "acme" }));
    expect(result.complete).toBe(true);
    expect(result.jobs).toHaveLength(2);
    const job = result.jobs[0];
    expect(job).toMatchObject({
      source: "greenhouse",
      externalId: "acme:4011",
      company: "Acme Robotics",
      country: "AE",
      city: "Dubai",
      applicationMethod: "form",
      atsProvider: "greenhouse",
      formSupport: "supported",
      canonicalUrl: "https://boards.greenhouse.io/acme/jobs/4011",
    });
    expect(job.descriptionText).toBe("We need Node.js experience.");
    expect(job.postedAt).toBe("2026-10-05T13:00:00.000Z");
    // No first_published: the date stays unknown rather than borrowing updated_at.
    expect(result.jobs[1].postedAt).toBeNull();
    expect(result.jobs[1].workMode).toBe("remote");
  });

  it("reads a Lever site", async () => {
    const { http } = client({
      "https://api.lever.co/v0/postings/globex": {
        body: [
          {
            id: "aaa-111",
            text: "Full Stack Developer",
            hostedUrl: "https://jobs.lever.co/globex/aaa-111",
            applyUrl: "https://jobs.lever.co/globex/aaa-111/apply",
            categories: { location: "Berlin, Germany", commitment: "Full-time" },
            workplaceType: "hybrid",
            createdAt: 1759900000000,
            description: "<p>Build things.</p>",
            lists: [{ text: "Requirements", content: "<li>React</li>" }],
            salaryRange: { min: 60000, max: 80000, currency: "eur", interval: "per-year-salary" },
          },
        ],
      },
    });
    const { jobs } = await getAdapter("lever")!.discoverJobs(ctx(http, { site: "globex" }));
    expect(jobs[0]).toMatchObject({
      externalId: "globex:aaa-111",
      company: "Globex",
      country: "DE",
      city: "Berlin",
      workMode: "hybrid",
      employmentType: "full_time",
      salaryMin: 60000,
      salaryCurrency: "EUR",
      applicationUrl: "https://jobs.lever.co/globex/aaa-111/apply",
      formSupport: "supported",
    });
    expect(jobs[0].descriptionText).toContain("• React");
  });

  it("reads an Ashby board and skips unlisted jobs", async () => {
    const { http } = client({
      "https://api.ashbyhq.com/posting-api/job-board/initech": {
        body: {
          jobs: [
            { id: "j1", title: "AI Engineer", jobUrl: "https://jobs.ashbyhq.com/initech/j1", location: "Riyadh", address: { postalAddress: { addressLocality: "Riyadh", addressCountry: "Saudi Arabia" } }, publishedAt: "2026-10-09T00:00:00Z", descriptionPlain: "LLM work", isListed: true },
            { id: "j2", title: "Hidden", jobUrl: "https://jobs.ashbyhq.com/initech/j2", isListed: false },
          ],
        },
      },
    });
    const { jobs } = await getAdapter("ashby")!.discoverJobs(ctx(http, { boardName: "initech" }));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ country: "SA", city: "Riyadh", atsProvider: "ashby" });
  });

  it("reads Remotive and Arbeitnow feeds as external links", async () => {
    const { http } = client({
      "https://remotive.com/api/remote-jobs": {
        body: { jobs: [{ id: 9, url: "https://remotive.com/remote-jobs/dev/9", title: "React Developer", company_name: "Hooli", job_type: "full_time", publication_date: "2026-10-08T10:00:00", candidate_required_location: "Worldwide", description: "<p>Remote React role</p>" }] },
      },
      "https://www.arbeitnow.com/api/job-board-api": {
        body: { data: [{ slug: "dev-1", company_name: "Pied Piper GmbH", title: "Backend Developer (m/w/d)", description: "<p>Go</p>", remote: false, url: "https://www.arbeitnow.com/jobs/dev-1", location: "Munich", created_at: 1759900000, job_types: ["full time"] }], links: { next: null } },
      },
    });
    const remotive = await getAdapter("remotive")!.discoverJobs(ctx(http, {}));
    expect(remotive.complete).toBe(false);
    expect(remotive.jobs[0]).toMatchObject({ workMode: "remote", remoteScope: "worldwide", applicationMethod: "external" });
    const arbeitnow = await getAdapter("arbeitnow")!.discoverJobs(ctx(http, {}));
    expect(arbeitnow.jobs[0]).toMatchObject({ country: "DE", city: "Munich", companyKey: "pied piper" });
  });

  it("reads structured job data from a company careers page after checking robots.txt", async () => {
    const page = `<html><body><script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: "Automation Engineer",
      hiringOrganization: { "@type": "Organization", name: "Wayne Enterprises", sameAs: "https://wayne.example" },
      jobLocation: { "@type": "Place", address: { addressLocality: "Doha", addressCountry: "QA" } },
      datePosted: "2026-10-01",
      description: "<p>Automate workflows.</p>",
      identifier: { "@type": "PropertyValue", value: "REQ-77" },
      applicationContact: { email: "careers@wayne.example" },
    })}</script><script>window.evil = 1</script></body></html>`;
    const { http, calls } = client({
      "https://wayne.example/robots.txt": { body: "User-agent: *\nAllow: /" },
      "https://wayne.example/careers": { body: page, headers: { "content-type": "text/html" } },
    });
    const { jobs } = await getAdapter("career_page")!.discoverJobs(ctx(http, { url: "https://wayne.example/careers" }));
    expect(calls[0]).toBe("https://wayne.example/robots.txt");
    expect(jobs[0]).toMatchObject({
      title: "Automation Engineer",
      company: "Wayne Enterprises",
      country: "QA",
      city: "Doha",
      applicationMethod: "email",
      contactEmail: "careers@wayne.example",
      contactEmailStatus: "listed_in_posting",
    });
    expect(jobs[0].postedAt).toBe("2026-10-01T00:00:00.000Z");
  });

  it("refuses a careers page that robots.txt disallows", async () => {
    const { http, calls } = client({
      "https://locked.example/robots.txt": { body: "User-agent: *\nDisallow: /" },
      "https://locked.example/careers": { body: "<html></html>" },
    });
    await expect(getAdapter("career_page")!.discoverJobs(ctx(http, { url: "https://locked.example/careers" }))).rejects.toMatchObject({
      kind: "blocked",
    });
    expect(calls).toEqual(["https://locked.example/robots.txt"]);
  });

  it("follows a careers page to the job board it embeds", async () => {
    expect(detectAtsReference('<iframe src="https://boards.greenhouse.io/embed/job_board?for=stark"></iframe>')).toEqual({
      provider: "greenhouse",
      config: { boardToken: "stark" },
    });
    expect(detectAtsReference("https://jobs.eu.lever.co/umbrella")).toEqual({ provider: "lever", config: { site: "umbrella", region: "eu" } });
    expect(extractJobPostings("<script type='application/ld+json'>{broken json</script>")).toEqual([]);
  });

  it("reports unavailable sources and bad responses as typed errors", async () => {
    const missing = client({});
    await expect(getAdapter("greenhouse")!.discoverJobs(ctx(missing.http, { boardToken: "nope" }))).rejects.toMatchObject({
      kind: "not_found",
      retryable: false,
    });
    const blocked = client({ "https://api.lever.co/v0/postings/x": { status: 403, body: {} } });
    await expect(getAdapter("lever")!.discoverJobs(ctx(blocked.http, { site: "x" }))).rejects.toMatchObject({ kind: "blocked" });
    const garbage = client({ "https://api.lever.co/v0/postings/y": { body: "<html>maintenance</html>" } });
    await expect(getAdapter("lever")!.discoverJobs(ctx(garbage.http, { site: "y" }))).rejects.toBeInstanceOf(SourceError);
    const limited = client({ "https://api.ashbyhq.com/posting-api/job-board/z": { status: 429, body: {} } });
    await expect(getAdapter("ashby")!.discoverJobs(ctx(limited.http, { boardName: "z" }))).rejects.toMatchObject({
      kind: "rate_limited",
      retryable: true,
    });
  });

  it("says why a keyed source cannot run instead of pretending", () => {
    expect(getAdapter("adzuna")!.unavailableReason({})).toMatch(/ADZUNA_APP_ID/);
    expect(getAdapter("jooble")!.unavailableReason({})).toMatch(/JOOBLE_API_KEY/);
    expect(getAdapter("greenhouse")!.unavailableReason({})).toBeNull();
  });

  it("validates source configuration and pasted URLs", () => {
    expect(getAdapter("greenhouse")!.configSchema.safeParse({ boardToken: "../etc/passwd" }).success).toBe(false);
    expect(parseSourceInput("https://job-boards.greenhouse.io/acme")).toEqual({ provider: "greenhouse", config: { boardToken: "acme" } });
    expect(parseSourceInput("https://example.com/careers")).toMatchObject({ provider: "career_page" });
    expect(parseSourceInput("http://example.com/careers")).toHaveProperty("error");
    expect(parseSourceInput("acme")).toHaveProperty("error");
    expect(parseSourceInput("acme", "lever")).toEqual({ provider: "lever", config: { site: "acme", region: "global" } });
  });
});

describe("network safety", () => {
  it("refuses private, local and non-http addresses", () => {
    for (const url of ["http://localhost:3000/x", "http://127.0.0.1/", "http://10.0.0.5/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd", "http://[::1]/", "https://db.internal/"]) {
      expect(() => assertPublicHttpUrl(url), url).toThrow(SourceError);
    }
    expect(assertPublicHttpUrl("https://boards.greenhouse.io/acme").hostname).toBe("boards.greenhouse.io");
  });

  it("throttles requests to the same host", async () => {
    const waits: number[] = [];
    const { impl } = fakeFetch({ "https://api.example.test/": { body: {} } });
    const http = new HttpClient({ fetch: impl, minIntervalMs: 1000, sleep: async (ms) => void waits.push(ms) });
    await http.json("https://api.example.test/a");
    await http.json("https://api.example.test/b");
    expect(waits.length).toBe(1);
    expect(waits[0]).toBeGreaterThan(900);
  });
});

describe("posting dates", () => {
  it("keeps an unknown date unknown", () => {
    expect(parsePostedAt(null, NOW)).toBeNull();
    expect(parsePostedAt("", NOW)).toBeNull();
    expect(parsePostedAt("yesterday-ish", NOW)).toBeNull();
    expect(parsePostedAt("2031-01-01", NOW)).toBeNull();
    expect(parsePostedAt("1999-01-01", NOW)).toBeNull();
    expect(parsePostedAt(1759900000, NOW)).toBe(new Date(1759900000000).toISOString());
  });

  it("counts preset windows in whole calendar days of the user's timezone", () => {
    // 12:00 UTC is 16:00 in Dubai on the 11th, so "today" starts at 20:00 UTC on the 10th.
    const today = resolveDateRange({ preset: "today", includeUnknown: false }, "Asia/Dubai", NOW);
    expect(today.from?.toISOString()).toBe("2026-10-10T20:00:00.000Z");
    const three = resolveDateRange({ preset: "3d", includeUnknown: false }, "Asia/Dubai", NOW);
    expect(three.from?.toISOString()).toBe("2026-10-08T20:00:00.000Z");
    const la = resolveDateRange({ preset: "today", includeUnknown: false }, "America/Los_Angeles", NOW);
    expect(la.from?.toISOString()).toBe("2026-10-11T07:00:00.000Z");
    expect(startOfLocalDay("2026-03-29", "Europe/London").toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(startOfLocalDay("2026-03-30", "Europe/London").toISOString()).toBe("2026-03-29T23:00:00.000Z");
  });

  it("applies a custom range inclusively and tolerates reversed dates", () => {
    const range = resolveDateRange({ preset: "custom", from: "2026-10-05", to: "2026-10-01", includeUnknown: false }, "UTC", NOW);
    expect(range.from?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(range.to?.toISOString()).toBe("2026-10-06T00:00:00.000Z");
    expect(matchesDateRange("2026-10-05T23:59:00Z", range)).toBe(true);
    expect(matchesDateRange("2026-10-06T00:00:00Z", range)).toBe(false);
    expect(matchesDateRange("2026-09-30T23:59:00Z", range)).toBe(false);
  });

  it("includes jobs with unknown dates only when asked to", () => {
    const strict = resolveDateRange({ preset: "7d", includeUnknown: false }, "UTC", NOW);
    const loose = resolveDateRange({ preset: "7d", includeUnknown: true }, "UTC", NOW);
    expect(matchesDateRange(null, strict)).toBe(false);
    expect(matchesDateRange(null, loose)).toBe(true);
    expect(matchesDateRange("2026-10-10T00:00:00Z", strict)).toBe(true);
    expect(matchesDateRange("2026-09-01T00:00:00Z", loose)).toBe(false);
  });
});

describe("locations", () => {
  it("parses common location formats", () => {
    expect(parseLocation("Dubai, United Arab Emirates")).toMatchObject({ city: "Dubai", country: "AE" });
    expect(parseLocation("San Francisco, CA")).toMatchObject({ city: "San Francisco Bay Area", country: "US", region: "CA" });
    expect(parseLocation("Toronto, ON, Canada")).toMatchObject({ city: "Toronto", country: "CA", region: "ON" });
    expect(parseLocation("Berlin, DE")).toMatchObject({ city: "Berlin", country: "DE" });
    expect(parseLocation("Bangalore, India")).toMatchObject({ city: "Bengaluru", country: "IN" });
    expect(parseLocation("Cambridge, MA")).toMatchObject({ city: "Cambridge", country: "US" });
    expect(parseLocation("Austin, Texas")).toMatchObject({ city: "Austin", country: "US" });
    expect(parseLocation("Remote - US")).toMatchObject({ country: "US", workMode: "remote", city: null });
    expect(parseLocation("Remote (Worldwide)")).toMatchObject({ workMode: "remote", remoteScope: "worldwide", country: null });
    expect(parseLocation("Hybrid - London, UK")).toMatchObject({ city: "London", country: "GB", workMode: "hybrid" });
    expect(parseLocation("Gurgaon, Haryana, India")).toMatchObject({ city: "Delhi NCR", country: "IN" });
  });

  it("does not mistake regions or country lists for a city", () => {
    expect(parseLocation("Remote - European Union")).toMatchObject({ city: null, country: null, workMode: "remote" });
    expect(parseLocation("EMEA")).toMatchObject({ city: null, country: null });
    const list = parseLocation("Remote (USA, UK, India, Mexico)");
    expect(list).toMatchObject({ city: null, country: null, workMode: "remote" });
    expect(list.remoteScope).toBe("USA, UK, India, Mexico");
    expect(parseLocation("Atlanta, Georgia, USA")).toMatchObject({ city: "Atlanta", country: "US" });
    const multi = parseLocation("Remote, Canada; Remote, United Kingdom; Remote, United States");
    expect(multi).toMatchObject({ country: null, workMode: "remote", remoteScope: "CA, GB, US" });
    expect(matchesLocation(multi, { countries: ["US"], cities: [], remoteOnly: false, remoteWorldwide: false, workModes: [] }).matches).toBe(true);
    // Several offices (not remote) still resolve to the first one listed.
    expect(parseLocation("London, UK; Berlin, Germany")).toMatchObject({ city: "London", country: "GB" });
    expect(parseLocation("Germany, Remote")).toMatchObject({ city: null, country: "DE" });
  });

  it("matches a remote role against the countries it says it is open to", () => {
    const scoped = { country: null, city: null, workMode: "remote", remoteScope: "USA, UK, India, Mexico" };
    const base = { cities: [], remoteOnly: false, remoteWorldwide: false, workModes: [] as string[] };
    expect(matchesLocation(scoped, { ...base, countries: ["IN"] }).matches).toBe(true);
    expect(matchesLocation(scoped, { ...base, countries: ["AE"] }).matches).toBe(false);
    // "Worldwide remote" does not widen a role that restricts itself to named countries.
    expect(matchesLocation(scoped, { ...base, countries: ["AE"], remoteWorldwide: true }).matches).toBe(false);
    expect(matchesLocation({ ...scoped, remoteScope: "USA Only" }, { ...base, countries: ["US"] }).matches).toBe(true);
  });

  it("resolves a bare city to a country only when the name is unambiguous", () => {
    expect(countryOfUniqueCity("Kassel")).toBe("DE");
    expect(countryOfUniqueCity("Springfield")).toBeNull();
    expect(countryOfUniqueCity("Zzyzx Nowhere")).toBeNull();
    expect(buildJob("arbeitnow", { externalId: "k1", title: "Developer", company: "Acme", locationText: "Kassel" })).toMatchObject({ city: "Kassel", country: "DE" });
    expect(buildJob("arbeitnow", { externalId: "k2", title: "Developer", company: "Acme", locationText: "Springfield" })).toMatchObject({ city: "Springfield", country: null });
  });

  it("leaves what it cannot place as unknown", () => {
    expect(parseLocation("")).toMatchObject({ city: null, country: null, workMode: null });
    expect(parseLocation("Multiple locations")).toMatchObject({ city: null, country: null });
    expect(parseLocation("Springfield")).toMatchObject({ city: "Springfield", country: null });
  });

  const prefs = { countries: ["AE", "SA"], cities: [{ name: "Dubai", country: "AE" }], remoteOnly: false, remoteWorldwide: false, workModes: [] as string[] };
  const job = (o: Partial<Parameters<typeof matchesLocation>[0]>) => ({ country: null, city: null, workMode: null, remoteScope: null, ...o });

  it("filters by selected countries and cities together", () => {
    expect(matchesLocation(job({ country: "AE", city: "Dubai" }), prefs).matches).toBe(true);
    // Cities were chosen for the UAE, so other UAE cities are out...
    expect(matchesLocation(job({ country: "AE", city: "Abu Dhabi" }), prefs).matches).toBe(false);
    // ...but Saudi Arabia has no city restriction.
    expect(matchesLocation(job({ country: "SA", city: "Jeddah" }), prefs).matches).toBe(true);
    expect(matchesLocation(job({ country: "DE", city: "Berlin" }), prefs).matches).toBe(false);
    expect(matchesLocation(job({}), prefs).matches).toBe(false);
    expect(matchesLocation(job({ country: "DE" }), { ...prefs, countries: [] }).matches).toBe(true);
  });

  it("handles remote preferences without assuming eligibility elsewhere", () => {
    const remote = job({ workMode: "remote", remoteScope: "worldwide" });
    expect(matchesLocation(remote, prefs).matches).toBe(false);
    expect(matchesLocation(remote, { ...prefs, remoteWorldwide: true }).matches).toBe(true);
    expect(matchesLocation(job({ workMode: "remote", country: "US", remoteScope: "USA Only" }), { ...prefs, remoteWorldwide: true }).matches).toBe(false);
    expect(matchesLocation(job({ workMode: "onsite", country: "AE", city: "Dubai" }), { ...prefs, remoteOnly: true }).matches).toBe(false);
    expect(matchesLocation(job({ workMode: "onsite", country: "AE", city: "Dubai" }), { ...prefs, workModes: ["remote", "hybrid"] }).matches).toBe(false);
  });
});

describe("application method classification", () => {
  it("accepts an email only when the posting asks candidates to apply to it", () => {
    expect(extractContactEmail("To apply, send your CV to jobs@acme.test with the subject line Backend.")).toMatchObject({
      email: "jobs@acme.test",
      status: "listed_in_posting",
    });
    expect(extractContactEmail("Interested candidates may email hr [at] acme [dot] ae")).toMatchObject({ email: "hr@acme.ae", status: "listed_in_posting" });
    expect(extractContactEmail("Our founder (jane@acme.test) started the company in 2019.")).toMatchObject({ status: "unverified" });
  });

  it("ignores addresses that exist for other purposes", () => {
    expect(extractContactEmail("If you need an accommodation, contact accommodations@acme.test.")).toBeNull();
    expect(extractContactEmail("Report fraud to security@acme.test. Privacy questions: privacy@acme.test")).toBeNull();
    expect(extractContactEmail("Do not reply to noreply@acme.test")).toBeNull();
    expect(extractContactEmail("No email here")).toBeNull();
    expect(extractContactEmail(null)).toBeNull();
  });

  it("never invents a recipient", () => {
    const info = classifyApplication({ description: "Great role at Acme. Apply on our site.", applicationUrl: "https://acme.test/apply" });
    expect(info.contact).toBeNull();
    expect(info.method).toBe("form");
    expect(info.formSupport).toBe("unknown");
  });

  it("routes each kind of posting to the right queue", () => {
    expect(classifyApplication({ description: "Send your resume to hr@acme.test", applicationUrl: "https://jobs.lever.co/acme/1/apply" }).method).toBe("form");
    expect(classifyApplication({ description: "Send your resume to hr@acme.test", applicationUrl: null }).method).toBe("email");
    expect(classifyApplication({ description: "x", applicationUrl: "https://acme.wd5.myworkdayjobs.com/job/1" })).toMatchObject({ method: "external", formSupport: "unsupported" });
    expect(classifyApplication({ description: "x", applicationUrl: "https://adzuna.com/land/1", isAggregatorLink: true }).method).toBe("external");
    expect(classifyApplication({ description: "Contact bob@acme.test for press.", applicationUrl: null }).method).toBe("unknown");
    expect(detectAts("https://job-boards.greenhouse.io/acme/jobs/1")).toEqual({ provider: "greenhouse", support: "supported" });
    expect(detectAts("not a url")).toBeNull();
  });
});

describe("deduplication", () => {
  const job = (o: Partial<NormalizedJob> & { externalId: string }): NormalizedJob =>
    buildJob(o.source ?? "greenhouse", {
      externalId: o.externalId,
      title: o.title ?? "Senior Backend Engineer",
      company: o.company ?? "Acme Inc.",
      locationText: o.locationText ?? "Dubai, UAE",
      applicationUrl: o.applicationUrl ?? `https://boards.greenhouse.io/acme/jobs/${o.externalId}`,
      descriptionText: "Node.js",
    })!;

  const stored = (j: NormalizedJob, id: string, duplicateOf: string | null = null): StoredJobRef => ({
    id,
    source: j.source,
    external_id: j.externalId,
    dedupe_key: j.dedupeKey,
    duplicate_of: duplicateOf,
    company_key: j.companyKey,
    title: j.title,
    city: j.city,
    country: j.country,
    canonical_url: j.canonicalUrl,
  });

  it("normalises companies, titles and URLs", () => {
    expect(normalizeCompany("Acme Technologies FZ-LLC")).toBe("acme");
    expect(normalizeCompany("ACME, Inc.")).toBe("acme");
    expect(dedupeKey({ company: "Acme Inc.", title: "Sr. Backend Engineer (m/f/d)", city: "Dubai", country: "AE", workMode: null })).toBe(
      "acme|senior backend engineer|dubai",
    );
    expect(canonicalizeUrl("https://WWW.Example.com/jobs/1/?utm_source=x&gh_src=y#apply")).toBe("https://example.com/jobs/1");
    expect(canonicalizeUrl("javascript:alert(1)")).toBeNull();
    expect(titleSimilarity("Senior Backend Engineer", "Backend Engineer, Senior")).toBe(1);
    expect(titleSimilarity("Backend Engineer", "Product Designer")).toBe(0);
    expect(htmlToText("<p>Hi</p><script>alert(1)</script><ul><li>One</li><li>Two &amp; three</li></ul>")).toBe("Hi\n\n• One\n• Two & three");
  });

  it("keeps a found application page when the feed is read again", () => {
    const j = job({ externalId: "77", title: "Web Developer" });
    const plan = planIngest([j], [{ ...stored(j, "id-1"), apply_resolved_at: "2026-10-12T00:00:00Z" }], []);
    expect(plan.updates[0].keepRoute).toBe(true);
    expect(planIngest([j], [stored(j, "id-1")], []).updates[0].keepRoute).toBe(false);
    const kept = withoutRoute(jobColumns(j, { required: [], preferred: [] }));
    expect(Object.keys(kept)).not.toEqual(expect.arrayContaining(["application_method", "application_url", "ats_provider", "form_support"]));
    expect(kept.title).toBe("Web Developer");
  });

  it("refreshes a job it has already seen instead of adding it again", () => {
    const j = job({ externalId: "1" });
    const plan = planIngest([j], [stored(j, "id-1")], []);
    expect(plan.inserts).toHaveLength(0);
    expect(plan.updates).toEqual([{ id: "id-1", primaryId: "id-1", job: j, keepRoute: false }]);
  });

  it("links the same job found on another source to the first record", () => {
    const first = job({ externalId: "1" });
    const viaFeed = job({ source: "remotive", externalId: "r-9", applicationUrl: "https://remotive.com/jobs/9", company: "ACME" });
    const plan = planIngest([viaFeed], [], [stored(first, "id-1")]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0]).toMatchObject({ duplicateOfId: "id-1", dedupeKey: first.dedupeKey });
  });

  it("matches on application URL even when the title is worded differently", () => {
    const first = job({ externalId: "1" });
    const reworded = job({ source: "career_page", externalId: "c-1", title: "Backend Developer (Senior)", applicationUrl: "https://boards.greenhouse.io/acme/jobs/1?utm_source=site" });
    const plan = planIngest([reworded], [], [stored(first, "id-1")]);
    expect(plan.inserts[0].duplicateOfId).toBe("id-1");
  });

  it("links near-identical titles at the same company and place, and never chains duplicates", () => {
    const primary = job({ externalId: "1" });
    const dup = stored(job({ source: "lever", externalId: "L1" }), "id-2", "id-1");
    // Same words in a different order: the keys differ, the titles are equivalent.
    const similar = job({ source: "ashby", externalId: "A1", title: "Backend Engineer, Senior", applicationUrl: "https://jobs.ashbyhq.com/acme/A1" });
    expect(similar.dedupeKey).not.toBe(primary.dedupeKey);
    const plan = planIngest([similar], [], [dup, stored(primary, "id-1")]);
    expect(plan.inserts[0].duplicateOfId).toBe("id-1");
    // A different team or level at the same company is a different job.
    const different = job({ source: "ashby", externalId: "A2", title: "Senior Backend Engineer, Payments", applicationUrl: "https://jobs.ashbyhq.com/acme/A2" });
    expect(planIngest([different], [], [stored(primary, "id-1")]).inserts[0].duplicateOfId).toBeNull();
  });

  it("keeps genuinely different jobs apart", () => {
    const backend = job({ externalId: "1" });
    const other = [
      job({ externalId: "2", title: "Product Designer" }),
      job({ externalId: "3", locationText: "Riyadh, Saudi Arabia" }),
      job({ externalId: "4", company: "Globex" }),
    ];
    const plan = planIngest(other, [], [stored(backend, "id-1")]);
    expect(plan.inserts.every((i) => i.duplicateOfId === null && i.duplicateOfIndex === null)).toBe(true);
  });

  it("deduplicates within a single batch", () => {
    const a = job({ externalId: "1" });
    const b = job({ source: "greenhouse", externalId: "2", applicationUrl: "https://boards.greenhouse.io/acme/jobs/2" });
    const plan = planIngest([a, b], [], []);
    expect(plan.inserts[0]).toMatchObject({ duplicateOfId: null, duplicateOfIndex: null });
    expect(plan.inserts[1]).toMatchObject({ duplicateOfIndex: 0, dedupeKey: a.dedupeKey });
  });

  it("drops records that are not usable jobs", () => {
    expect(buildJob("lever", { externalId: "x", title: "", company: "Acme" })).toBeNull();
    expect(buildJob("lever", { externalId: "", title: "Dev", company: "Acme" })).toBeNull();
    const minimal = buildJob("lever", { externalId: "x", title: "Dev", company: "Acme" })!;
    expect(minimal).toMatchObject({ country: null, city: null, postedAt: null, salaryMin: null, contactEmail: null, applicationMethod: "unknown" });
  });
});

describe("hiring-thread postings", () => {
  const comment = (text: string, id = 101) => ({ id, created_at: "2026-10-01T15:02:37Z", text });
  const job = (text: string) => {
    const raw = parseHiringComment(comment(text));
    return raw ? buildJob("hn_hiring", raw, NOW) : null;
  };

  it("reads company, role, location and work mode from the header line", () => {
    const raw = parseHiringComment(
      comment(
        'Acme Robotics (YC W21) (<a href="https:&#x2F;&#x2F;acme.test">https:&#x2F;&#x2F;acme.test</a>) | Senior Frontend Engineer | Berlin, Germany | HYBRID | TypeScript &#x2F; React | €80k-€95k<p>We build things.<p>Send your CV to jobs@acme.test',
      ),
    )!;
    expect(raw.company).toBe("Acme Robotics");
    expect(raw.title).toBe("Senior Frontend Engineer");
    expect(raw.workMode).toBe("hybrid");
    // The tech stack and the salary are not locations.
    expect(raw.locationText).toBe("Berlin, Germany, HYBRID");
    expect(raw.sourceUrl).toBe("https://news.ycombinator.com/item?id=101");
    expect(raw.companyWebsite).toBe("https://acme.test");

    const built = buildJob("hn_hiring", raw, NOW)!;
    expect(built).toMatchObject({ country: "DE", city: "Berlin", applicationMethod: "email", contactEmail: "jobs@acme.test", contactEmailStatus: "listed_in_posting" });
    expect(built.contactEmailEvidence).toBe("Send your CV to jobs@acme.test");
    expect(built.postedAt).toBe("2026-10-01T15:02:37.000Z");
  });

  it("skips comments that are not postings rather than guessing a company", () => {
    expect(parseHiringComment(comment("Is anyone else seeing fewer remote roles this month?"))).toBeNull();
    expect(parseHiringComment(comment("Senior Engineer | looking for work | Remote"))).toBeNull();
    expect(parseHiringComment(comment(""))).toBeNull();
  });

  it("does not invent a role when the header names none", () => {
    const raw = parseHiringComment(comment("Beta Labs | REMOTE (US) | Full-time<p>Lots of roles, see below."))!;
    expect(raw.title).toBe("Open roles at Beta Labs");
    expect(raw.workMode).toBe("remote");
  });

  it("uses the employer's own application link when the posting gives one", () => {
    const built = job('Gamma | Backend Engineer | REMOTE<p>Apply: <a href="https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;gamma&#x2F;123">https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;gamma&#x2F;123</a>')!;
    expect(built).toMatchObject({ applicationMethod: "form", atsProvider: "ashby", formSupport: "supported", applicationUrl: "https://jobs.ashbyhq.com/gamma/123" });
  });

  it("treats an address as the way to apply only when the sentence it is in says so", () => {
    const status = (sentence: string) => {
      const built = job(`Delta | Web Developer | REMOTE<p>We are a small team.<p>${sentence}`)!;
      return [built.contactEmailStatus, built.applicationMethod];
    };
    expect(status("Email maria@delta.test with three things you built.")).toEqual(["listed_in_posting", "email"]);
    expect(status("Interested? Contact Maria Lopez, maria@delta.test.")).toEqual(["listed_in_posting", "email"]);
    expect(status("Apply: email me at maria@delta.test")).toEqual(["listed_in_posting", "email"]);
    // An address on its own, with nothing saying what it is for, stays unverified.
    expect(status("maria@delta.test")).toEqual(["unverified", "external"]);
    // The poster says not to apply to this address.
    expect(status("Reach out to me at maria@delta.test with questions, but please don't send applications my way.")).toEqual([null, "external"]);
  });

  it("keeps the looser wording for employer-written postings only", () => {
    const text = "If you are uncertain whether you have been contacted by an official employee, reach out to jobs@corp.test";
    expect(extractContactEmail(text)?.status).toBe("unverified");
    expect(extractContactEmail(text, { directPosting: true })?.status).toBe("listed_in_posting");
    // An earlier paragraph about applying does not vouch for an address in a later one.
    const twoParagraphs = htmlToText("Apply at our careers page.<p>Press enquiries are separate.<p>Office: hello@corp.test");
    expect(extractContactEmail(twoParagraphs, { directPosting: true })?.status).toBe("unverified");
  });
});
describe("finding the employer's application page behind a job-board link", () => {
  const listing = { source: "arbeitnow", source_url: "https://www.arbeitnow.com/jobs/companies/acme/web-developer-berlin-1", description_text: "Build things." };

  /** Answers the board's apply link as if it had redirected to `landsOn`. */
  const board = (landsOn: string, robots = "User-agent: *\nAllow: /") => {
    const calls: string[] = [];
    const impl = async (input: string) => {
      calls.push(input);
      if (input.endsWith("/robots.txt")) return new Response(robots);
      const res = new Response("<html></html>");
      Object.defineProperty(res, "url", { value: landsOn });
      return res;
    };
    return { http: new HttpClient({ fetch: impl, minIntervalMs: 0, sleep: async () => {} }), calls };
  };

  it("follows the board's apply link to a supported application form", async () => {
    const { http, calls } = board("https://jobs.ashbyhq.com/acme/123?utm_source=arbeitnow");
    const result = await resolveApplicationRoute(listing, http);
    expect(calls).toContain("https://www.arbeitnow.com/jobs/companies/acme/web-developer-berlin-1/apply");
    expect(result).toMatchObject({
      outcome: "resolved",
      route: { method: "form", atsProvider: "ashby", formSupport: "supported", applicationUrl: "https://jobs.ashbyhq.com/acme/123?utm_source=arbeitnow" },
    });
  });

  it("treats an application system it has not been checked against as an unverified form", async () => {
    const result = await resolveApplicationRoute(listing, board("https://join.com/companies/acme/123-web-developer").http);
    expect(result).toMatchObject({ outcome: "resolved", route: { method: "form", atsProvider: "join", formSupport: "unknown" } });
  });

  it("does not offer to automate a system that needs an account", async () => {
    const result = await resolveApplicationRoute(listing, board("https://acme.wd3.myworkdayjobs.com/careers/job/1").http);
    expect(result).toMatchObject({ outcome: "resolved", route: { method: "external", formSupport: "unsupported" } });
  });

  it("reports a link that only leads back to a job board", async () => {
    const result = await resolveApplicationRoute(listing, board("https://www.arbeitnow.com/jobs/companies/acme/web-developer-berlin-1").http);
    expect(result.outcome).toBe("unavailable");
  });

  it("stops when the board's robots rules disallow the apply link", async () => {
    const { http, calls } = board("https://join.com/companies/acme/1", "User-agent: *\nDisallow: /jobs/");
    const result = await resolveApplicationRoute(listing, http);
    expect(result.outcome).toBe("unavailable");
    expect(calls.filter((c) => !c.endsWith("/robots.txt"))).toEqual([]);
  });

  it("makes no request for boards with no followable apply link, or for a link on another host", async () => {
    const { http, calls } = board("https://join.com/companies/acme/1");
    expect((await resolveApplicationRoute({ ...listing, source: "remotive", source_url: "https://remotive.com/remote-jobs/x-1" }, http)).outcome).toBe("unavailable");
    expect((await resolveApplicationRoute({ ...listing, source_url: "https://evil.test/jobs/1" }, http)).outcome).toBe("unavailable");
    expect(calls).toEqual([]);
  });
});

describe("more public job boards", () => {
  it("turns role titles and skills into single-word topic tags", () => {
    expect(topicTags(["Frontend Developer", "Shopify Developer", "React.js", "Web Developer", "Next.js"], 3)).toEqual(["frontend", "shopify", "react"]);
    expect(topicTags(["Senior Engineer", "UI"], 3)).toEqual([]);
  });

  it("chooses The Muse categories from role titles, and none for unrelated ones", () => {
    expect(museCategories(["Frontend Developer", "Data Analyst", "Shopify Developer"])).toEqual(["Software Engineering", "Data and Analytics"]);
    expect(museCategories(["Chef"])).toEqual([]);
  });

  it("reads Remote OK, skipping its terms notice and keeping the link back to the listing", async () => {
    const { http } = client({
      "https://remoteok.com/api": {
        body: [
          { legal: "API Terms of Service: Please link back to the URL on Remote OK." },
          { id: "77", position: "Frontend Developer", company: "Acme", url: "https://remoteOK.com/remote-jobs/77", location: "", date: "2026-10-13T08:00:00+00:00", description: "<p>React</p>", salary_min: 0, salary_max: 0, tags: ["react"] },
          { id: "78", position: "Shopify Developer", company: "Shop Co", url: "https://remoteOK.com/remote-jobs/78", location: "Ireland", date: "2026-10-12T08:00:00+00:00", salary_min: 60000, salary_max: 80000 },
        ],
      },
    });
    const { jobs } = await remoteok.discoverJobs(ctx(http, {}, { keywords: [] }));
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ title: "Frontend Developer", sourceUrl: "https://remoteok.com/remote-jobs/77", workMode: "remote", remoteScope: "worldwide", salaryMin: null });
    expect(jobs[1]).toMatchObject({ remoteScope: "Ireland", salaryMin: 60000, salaryCurrency: "USD", salaryPeriod: "year" });
  });

  it("reads the We Work Remotely feed: company and role from the title, HTML from the encoded description", () => {
    const xml = `<rss><channel><title>We Work Remotely</title><item>
      <title>Acme: Senior Frontend Engineer</title><region>Anywhere in the World</region><country></country>
      <category>Front-End Programming</category><type>Full-Time</type>
      <description>&lt;p&gt;We use &lt;strong&gt;React&lt;/strong&gt;&lt;/p&gt;</description>
      <pubDate>Wed, 14 Oct 2026 07:31:00 +0000</pubDate>
      <link>https://weworkremotely.com/remote-jobs/acme-senior-frontend-engineer</link></item>
      <item><title>Beta: Support Lead</title><region>USA Only</region><link>https://weworkremotely.com/remote-jobs/beta-support</link></item>
    </channel></rss>`;
    const raws = parseWeWorkRemotely(xml);
    expect(raws).toHaveLength(2);
    expect(raws[0]).toMatchObject({ company: "Acme", title: "Senior Frontend Engineer", remoteScope: "worldwide", employmentType: "Full-Time", externalId: "remote-jobs/acme-senior-frontend-engineer" });
    expect(raws[0].descriptionHtml).toBe("<p>We use <strong>React</strong></p>");
    expect(raws[1]).toMatchObject({ company: "Beta", locationText: "Remote (USA Only)", remoteScope: "USA Only" });
  });
});
