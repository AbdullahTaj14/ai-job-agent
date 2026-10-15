import type { Metadata } from "next";
import Link from "next/link";
import { JobResults } from "@/components/job-results";
import { EmptyState, PageHeader, buttonClass } from "@/components/ui";
import { parseJobFilters, requireOnboarded, searchJobs } from "@/lib/data";

export const metadata: Metadata = { title: "Saved Jobs" };

export default async function SavedPage({ searchParams }: PageProps<"/saved">) {
  const ctx = await requireOnboarded();
  const params = await searchParams;
  // Saved jobs are shown regardless of the default location and date preferences
  // unless the user filters this page explicitly.
  const base = parseJobFilters({ ...params, view: "saved" }, ctx.prefs);
  const filters = params.f
    ? base
    : { ...base, countries: [], cities: [], minScore: 0, workModes: [], employmentTypes: [], levels: [], date: { preset: "any" as const, includeUnknown: true } };
  const { jobs, total, pages } = await searchJobs(ctx, filters);

  return (
    <>
      <PageHeader title="Saved Jobs" description="Jobs you set aside and have not started an application for. Once you add one to your applications, it leaves this list." />
      <JobResults
        action="/saved"
        timeZone={ctx.prefs.timezone}
        filters={filters}
        params={params}
        jobs={jobs}
        total={total}
        pages={pages}
        empty={
          <EmptyState title="No saved jobs" action={<Link href="/search" className={buttonClass("primary")}>Browse jobs</Link>}>
            Open a job in Job Search and choose Save to keep it here.
          </EmptyState>
        }
      />
    </>
  );
}
