import Link from "next/link";
import type { ReactNode } from "react";
import { JobList } from "@/components/job-list";
import { SearchFilters } from "@/components/search-filters";
import { EmptyState, buttonClass } from "@/components/ui";
import type { JobFilters } from "@/lib/data";
import type { JobFeedRow } from "@/lib/db/types";

type Params = Record<string, string | string[] | undefined>;

function pageHref(action: string, params: Params, page: number): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "page" || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) query.append(key, v);
  }
  if (page > 1) query.set("page", String(page));
  const s = query.toString();
  return s ? `${action}?${s}` : action;
}

/** Filters, result list and pagination shared by Job Search and Saved Jobs. */
export function JobResults({
  action,
  view,
  filters,
  params,
  jobs,
  total,
  pages,
  empty,
  timeZone,
}: {
  action: string;
  view?: string;
  filters: JobFilters;
  params: Params;
  jobs: JobFeedRow[];
  total: number;
  pages: number;
  empty: ReactNode;
  /** The saved timezone that posting-date filters are counted in. */
  timeZone: string;
}) {
  return (
    <>
      <SearchFilters filters={filters} action={action} view={view} timeZone={timeZone} />
      <p className="mb-2 text-sm text-muted" aria-live="polite">
        {total === 0 ? "No jobs match these filters." : `${total.toLocaleString()} job${total === 1 ? "" : "s"}${pages > 1 ? ` · page ${filters.page} of ${pages}` : ""}`}
      </p>
      {jobs.length === 0 ? empty : <JobList jobs={jobs} />}
      {pages > 1 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between">
          {filters.page > 1 ? (
            <Link href={pageHref(action, params, filters.page - 1)} className={buttonClass("secondary")}>Previous</Link>
          ) : (
            <span />
          )}
          {filters.page < pages ? <Link href={pageHref(action, params, filters.page + 1)} className={buttonClass("secondary")}>Next</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

export function NoJobsYet({ hasAnyJobs }: { hasAnyJobs: boolean }) {
  return hasAnyJobs ? (
    <EmptyState title="Nothing matches these filters">Widen the posting date, lower the minimum match, or include jobs with unknown posting dates.</EmptyState>
  ) : (
    <EmptyState title="No jobs discovered yet" action={<Link href="/settings#targets" className={buttonClass("secondary")}>Edit preferences</Link>}>
      Press &quot;Search for jobs&quot; above. The search uses the role titles from your resume and the locations in your preferences.
    </EmptyState>
  );
}
