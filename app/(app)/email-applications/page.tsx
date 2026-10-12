import type { Metadata } from "next";
import Link from "next/link";
import { BatchPanel } from "@/components/batch-panel";
import { EligibleJobs } from "@/components/eligible-jobs";
import { EmailQueue } from "@/components/email-queue";
import { Notice, PageHeader } from "@/components/ui";
import { getApplications, getBatches, getEligibleJobs, getGmailConnection, getResumes, requireOnboarded } from "@/lib/data";
import { env } from "@/lib/env";
import { isLlmConfigured } from "@/lib/llm";

export const metadata: Metadata = { title: "Email Applications" };

export default async function EmailApplicationsPage() {
  const ctx = await requireOnboarded();
  const [applications, eligible, batches, gmail, resumes] = await Promise.all([
    getApplications(ctx, { method: "email", statuses: ["needs_review", "ready_to_apply", "queued", "sending", "failed", "needs_attention", "submission_unconfirmed"] }),
    getEligibleJobs(ctx, "email"),
    getBatches(ctx, ["email"], 4),
    getGmailConnection(ctx),
    getResumes(ctx),
  ]);
  const connected = gmail?.status === "connected";
  const names = Object.fromEntries(applications.map((a) => [a.id, `${a.job.title} · ${a.job.company} → ${a.email?.recipient || "no recipient"}`]));
  // Items for applications that have since left the active lists still need a readable name.
  const live = batches.filter((b) => b.status !== "cancelled").slice(0, 2);
  const missingNames = live.flatMap((b) => b.items.map((i) => i.application_id)).filter((id) => !names[id]);
  if (missingNames.length) {
    const done = await getApplications(ctx, { method: "email", limit: 500 });
    for (const a of done) names[a.id] ??= `${a.job.title} · ${a.job.company} → ${a.email?.recipient || "no recipient"}`;
  }

  return (
    <>
      <PageHeader
        title="Email Applications"
        description="Jobs that accept applications by email. Each email is written for one job from your verified profile, reviewed by you, and sent from your own Gmail only after you approve and start a batch."
      />
      <div className="space-y-5">
        {!connected ? (
          <Notice tone="warning" title={gmail ? "Gmail needs to be reconnected" : "Gmail is not connected"}>
            You can prepare and review emails now. To send them, <Link href="/settings#gmail" className="underline">connect Gmail in Settings</Link>.
          </Notice>
        ) : null}
        {!isLlmConfigured() ? (
          <Notice tone="warning" title="No AI provider is configured">
            Until {env.llmKeyVariable} is set on the server, drafts use a standard template built from your profile. You can edit every draft.
          </Notice>
        ) : null}
        {ctx.prefs.emergency_stop ? <Notice tone="danger" title="Emergency stop is on">Nothing will be sent until you clear it.</Notice> : null}

        {live.map((batch) => (
          <BatchPanel
            key={batch.id}
            batch={batch}
            names={names}
            paused={ctx.prefs.automation_paused}
            blockedReason={!connected ? "Connect Gmail in Settings before starting." : ctx.prefs.emergency_stop ? "Emergency stop is on." : undefined}
            labels={{
              title: "Email batch",
              done: "Sent",
              start: "Start sending",
              startConfirm: "Send {n} email(s) now from your Gmail account? Each goes to the recipient shown in the batch.",
            }}
          />
        ))}

        <EligibleJobs jobs={eligible} method="email" />
        <EmailQueue applications={applications} resumes={resumes} canGenerate={isLlmConfigured()} />
      </div>
    </>
  );
}
