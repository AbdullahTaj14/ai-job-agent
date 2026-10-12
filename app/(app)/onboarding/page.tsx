import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ResumeUploader } from "@/components/resume-uploader";
import { Badge, Card, Notice, PageHeader, buttonClass, cx } from "@/components/ui";
import { getContext, getResumes } from "@/lib/data";
import { env } from "@/lib/env";
import { isLlmConfigured } from "@/lib/llm";

export const metadata: Metadata = { title: "Get started" };

function Step({ index, title, state, children }: { index: number; title: string; state: "done" | "current" | "upcoming"; children?: ReactNode }) {
  return (
    <Card className={cx("px-5 py-4", state === "upcoming" && "opacity-60")}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">
          <span className="mr-2 tabular-nums text-faint">{index}.</span>
          {title}
        </h2>
        <Badge tone={state === "done" ? "success" : state === "current" ? "info" : "neutral"}>
          {state === "done" ? "Done" : state === "current" ? "Next" : "Later"}
        </Badge>
      </div>
      {state !== "upcoming" && children ? <div className="mt-3">{children}</div> : null}
    </Card>
  );
}

export default async function OnboardingPage() {
  const ctx = await getContext();
  const resumes = await getResumes(ctx);

  const hasProfile = Boolean(ctx.profile);
  const confirmed = Boolean(ctx.profile?.confirmed_at);
  // Worldwide remote is on by default, so a country is what shows the user has chosen where to look.
  const hasTargets = ctx.prefs.preferred_roles.length > 0 && ctx.prefs.target_countries.length > 0;
  const steps = [hasProfile, confirmed, hasTargets];
  const current = steps.findIndex((done) => !done);
  const state = (i: number): "done" | "current" | "upcoming" => (steps[i] ? "done" : i === current ? "current" : "upcoming");
  const failed = resumes.find((r) => r.extraction_status === "failed");

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Set up your job search"
        description="Everything starts from your resume. The agent only uses what your resume says and what you confirm."
      />
      <div className="space-y-3">
        <Step index={1} title="Upload your resume" state={state(0)}>
          {!isLlmConfigured() ? (
            <div className="mb-3">
              <Notice tone="warning" title="No AI provider is configured">
                The file can be uploaded, but it cannot be analysed until {env.llmKeyVariable} is set on the server.
              </Notice>
            </div>
          ) : null}
          {hasProfile ? (
            <p className="text-sm text-muted">
              {resumes.length} resume{resumes.length === 1 ? "" : "s"} on file. Manage them in{" "}
              <Link href="/profile" className="underline underline-offset-4">Resume &amp; Profile</Link>.
            </p>
          ) : (
            <>
              {failed ? (
                <div className="mb-3">
                  <Notice tone="danger" title={`"${failed.original_filename}" could not be analysed`}>
                    {failed.extraction_error ?? "Try again, or upload a different file."}
                  </Notice>
                </div>
              ) : null}
              <ResumeUploader hasConfirmedProfile={false} onDoneHref="/profile" />
            </>
          )}
        </Step>

        <Step index={2} title="Review and confirm your profile" state={state(1)}>
          <p className="text-sm text-muted">
            Check what was extracted, correct anything that is wrong, and fill in what is missing. Each field shows whether it came from your resume or was inferred.
          </p>
          <Link href="/profile" className={cx(buttonClass(confirmed ? "secondary" : "primary"), "mt-3")}>
            {confirmed ? "View profile" : "Review profile"}
          </Link>
        </Step>

        <Step index={3} title="Choose where and what to search" state={state(2)}>
          <p className="text-sm text-muted">
            Pick target countries and cities, the roles you want, and how recent postings should be. The roles from your resume are already filled in.
            Saving starts a search.
          </p>
          <Link href="/settings#targets" className={cx(buttonClass(hasTargets ? "secondary" : "primary"), "mt-3")}>
            {hasTargets ? "Edit preferences" : "Set preferences"}
          </Link>
        </Step>

        {current === -1 ? (
          <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <p className="text-sm">
              You are set up. The built-in job feeds are on; add company career pages or more feeds in{" "}
              <Link href="/settings#sources" className="underline underline-offset-4">Settings</Link> at any time.
            </p>
            <Link href="/search" className={buttonClass("primary")}>
              See your jobs
            </Link>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
