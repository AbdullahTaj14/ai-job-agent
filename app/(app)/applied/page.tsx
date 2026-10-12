import type { Metadata } from "next";
import { AppliedList, type SourceLink } from "@/components/applied-list";
import { PageHeader } from "@/components/ui";
import { APPLIED_STATUSES } from "@/lib/applications/state";
import { getApplicationEvents, getApplications, getGmailConnection, requireOnboarded } from "@/lib/data";

export const metadata: Metadata = { title: "Applied Jobs" };

export default async function AppliedPage() {
  const ctx = await requireOnboarded();
  const [applications, gmail] = await Promise.all([
    getApplications(ctx, { statuses: [...APPLIED_STATUSES, "submission_unconfirmed"], limit: 500 }),
    getGmailConnection(ctx),
  ]);
  const jobIds = [...new Set(applications.map((a) => a.job_id))];
  const [events, sourceRows] = await Promise.all([
    getApplicationEvents(ctx, applications.map((a) => a.id)),
    jobIds.length
      ? ctx.supabase.from("jobs").select("id, duplicate_of, source, source_url").or(`id.in.(${jobIds.join(",")}),duplicate_of.in.(${jobIds.join(",")})`)
      : Promise.resolve({ data: [] }),
  ]);
  // Every source the same job was found on, grouped under the record that was applied to.
  const links: SourceLink[] = ((sourceRows.data as { id: string; duplicate_of: string | null; source: string; source_url: string | null }[] | null) ?? []).map((row) => ({
    jobId: row.duplicate_of && jobIds.includes(row.duplicate_of) ? row.duplicate_of : row.id,
    source: row.source,
    url: row.source_url,
  }));

  return (
    <>
      <PageHeader
        title="Applied Jobs"
        description="Applications that were confirmed as sent or submitted, with the evidence for each. Applied jobs no longer appear as new results in Job Search."
      />
      <AppliedList applications={applications} events={events} links={links} gmailAccount={gmail?.account_identity ?? null} />
    </>
  );
}
