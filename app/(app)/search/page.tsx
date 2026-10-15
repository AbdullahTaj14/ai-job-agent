import type { Metadata } from "next";
import { DiscoveryPanel } from "@/components/discovery-panel";
import { JobResults, NoJobsYet } from "@/components/job-results";
import { PageHeader } from "@/components/ui";
import { getLatestDiscoveryRun, getSources, parseJobFilters, requireOnboarded, searchJobs } from "@/lib/data";

export const metadata: Metadata = { title: "Job Search" };

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const ctx = await requireOnboarded();
  const params = await searchParams;
  const view = params.view === "excluded" || params.view === "all" ? params.view : undefined;
  const filters = parseJobFilters({ ...params, view: view ?? "active" }, ctx.prefs);
  const [{ jobs, total, pages }, { count }, run, sources] = await Promise.all([
    searchJobs(ctx, filters),
    ctx.supabase.from("job_matches").select("id", { count: "exact", head: true }),
    getLatestDiscoveryRun(ctx),
    getSources(ctx),
  ]);
  const blockedReason = ctx.prefs.emergency_stop
    ? "Emergency stop is on."
    : sources.some((s) => s.active)
      ? undefined
      : "Every job source is switched off. Turn at least one on in Settings.";

  return (
    <>
      <PageHeader
        title="Job Search"
        description="Jobs discovered from your sources, ranked against your verified profile. Once you add a job to your applications it leaves this list; find it under Email Applications, Form Applications or Applied Jobs."
        actions={
          <nav aria-label="Result view" className="flex gap-1 text-sm">
            {[
              ["", "Active"],
              ["excluded", "Excluded"],
              ["all", "Everything"],
            ].map(([value, label]) => (
              <a
                key={value}
                href={value ? `/search?view=${value}` : "/search"}
                aria-current={(view ?? "") === value ? "page" : undefined}
                className={`rounded-md px-2.5 py-1 ${(view ?? "") === value ? "bg-surface-2 font-medium" : "text-muted hover:text-text"}`}
              >
                {label}
              </a>
            ))}
          </nav>
        }
      />
      <div className="mb-5">
        <DiscoveryPanel initialRun={run} canRun={!blockedReason} blockedReason={blockedReason} />
      </div>
      <JobResults action="/search" view={view} timeZone={ctx.prefs.timezone} filters={filters} params={params} jobs={jobs} total={total} pages={pages} empty={<NoJobsYet hasAnyJobs={(count ?? 0) > 0} />} />
    </>
  );
}
