import type { Metadata } from "next";
import { BatchPanel } from "@/components/batch-panel";
import { AutoRefresh } from "@/components/client";
import { EligibleJobs } from "@/components/eligible-jobs";
import { FormQueue } from "@/components/form-queue";
import { Notice, PageHeader } from "@/components/ui";
import { getApplications, getBatches, getEligibleJobs, getResumes, requireOnboarded } from "@/lib/data";
import { isLlmConfigured } from "@/lib/llm";

export const metadata: Metadata = { title: "Form Applications" };

export default async function FormApplicationsPage() {
  const ctx = await requireOnboarded();
  const [applications, eligible, batches, resumes] = await Promise.all([
    getApplications(ctx, { method: "form", statuses: ["needs_review", "ready_to_apply", "queued", "submitting", "failed", "needs_attention", "submission_unconfirmed"] }),
    getEligibleJobs(ctx, "form"),
    getBatches(ctx, ["form", "form_preflight"], 6),
    getResumes(ctx),
  ]);
  const names = Object.fromEntries(applications.map((a) => [a.id, `${a.job.title} · ${a.job.company}`]));
  const submitBatches = batches.filter((b) => b.batch_type === "form" && b.status !== "cancelled").slice(0, 2);
  const checking = batches.some((b) => b.batch_type === "form_preflight" && b.status === "running");
  const missingNames = submitBatches.flatMap((b) => b.items.map((i) => i.application_id)).filter((id) => !names[id]);
  if (missingNames.length) {
    const all = await getApplications(ctx, { method: "form", limit: 500 });
    for (const a of all) names[a.id] ??= `${a.job.title} · ${a.job.company}`;
  }

  return (
    <>
      <PageHeader
        title="Form Applications"
        description="Jobs applied to through an online form. The agent fills only what your verified profile and approved answers cover, stops when a form asks for anything else, and never tries to get past a CAPTCHA or login."
      />
      <AutoRefresh active={checking} intervalMs={4000} />
      <div className="space-y-5">
        {ctx.prefs.emergency_stop ? <Notice tone="danger" title="Emergency stop is on">Nothing will be submitted until you clear it.</Notice> : null}
        {checking ? <Notice tone="info">Checking forms in the background worker. Results appear on each application as they finish.</Notice> : null}

        {submitBatches.map((batch) => (
          <BatchPanel
            key={batch.id}
            batch={batch}
            names={names}
            paused={ctx.prefs.automation_paused}
            blockedReason={ctx.prefs.emergency_stop ? "Emergency stop is on." : undefined}
            labels={{
              title: "Form batch",
              done: "Submitted",
              start: "Start submitting",
              startConfirm: "Fill in and submit {n} application form(s) now? Each is submitted only if every required question has a verified answer.",
            }}
          />
        ))}

        <EligibleJobs jobs={eligible} method="form" />
        <FormQueue applications={applications} resumes={resumes} canGenerate={isLlmConfigured()} />
      </div>
    </>
  );
}
