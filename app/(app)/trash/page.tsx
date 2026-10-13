import type { Metadata } from "next";
import { TrashList } from "@/components/trash-list";
import { PageHeader } from "@/components/ui";
import { getApplications, requireOnboarded } from "@/lib/data";

export const metadata: Metadata = { title: "Trash" };

export default async function TrashPage() {
  const ctx = await requireOnboarded();
  const applications = await getApplications(ctx, { statuses: ["withdrawn"], limit: 500 });

  return (
    <>
      <PageHeader
        title="Trash"
        description="Applications you withdrew. Nothing here is sent or submitted. One that was withdrawn before it went out can be restored; its job stays out of Job Search either way."
      />
      <TrashList applications={applications} />
    </>
  );
}
