import type { Metadata } from "next";
import { ProfileEditor } from "@/components/profile-editor";
import { AnswerBank, ResumeList } from "@/components/profile-panels";
import { ResumeUploader } from "@/components/resume-uploader";
import { Badge, Card, EmptyState, Notice, PageHeader, formatDate } from "@/components/ui";
import { getAnswers, getContext, getResumes } from "@/lib/data";
import { CandidateProfileSchema } from "@/lib/resume/schema";

export const metadata: Metadata = { title: "Resume & Profile" };

export default async function ProfilePage({ searchParams }: PageProps<"/profile">) {
  const ctx = await getContext();
  const [resumes, answers, params] = await Promise.all([getResumes(ctx), getAnswers(ctx), searchParams]);
  const parsed = ctx.profile ? CandidateProfileSchema.safeParse(ctx.profile.profile) : null;
  const confirmed = Boolean(ctx.profile?.confirmed_at);
  const question = typeof params.question === "string" ? params.question.slice(0, 300) : undefined;

  return (
    <>
      <PageHeader
        title="Resume & Profile"
        description="Your verified profile is the only source of facts the agent uses when it writes emails or fills forms."
        actions={
          ctx.profile ? (
            <>
              <Badge tone={confirmed ? "success" : "warning"}>{confirmed ? `Confirmed ${formatDate(ctx.profile.confirmed_at)}` : "Not confirmed"}</Badge>
              <Badge>{ctx.profile.completeness}% complete</Badge>
            </>
          ) : null
        }
      />

      <div className="space-y-5">
        <Card className="px-4 py-4">
          <h2 className="text-sm font-semibold">Resumes</h2>
          <p className="mt-0.5 mb-2 text-xs text-muted">Keep several versions. The default one is attached unless you choose another for an application.</p>
          <ResumeList resumes={resumes} />
          <div className="mt-4">
            <ResumeUploader hasConfirmedProfile={confirmed} />
          </div>
        </Card>

        {!ctx.profile ? (
          <EmptyState title="No profile yet">Upload a resume above. Your profile is built from it and nothing else.</EmptyState>
        ) : parsed?.success ? (
          <>
            {!confirmed ? (
              <Notice tone="warning" title="Review needed">
                This profile was extracted by AI and has not been confirmed. Check each section, then confirm at the bottom of the page.
              </Notice>
            ) : null}
            {/* Remount the editor when a new resume replaces the profile. */}
            <ProfileEditor key={ctx.profile.profile_version} initial={parsed.data} confirmed={confirmed} />
          </>
        ) : (
          <Notice tone="danger" title="The stored profile could not be read">
            Analyse a resume again to rebuild it.
          </Notice>
        )}

        <div id="answers" className="scroll-mt-6">
          <AnswerBank answers={answers} prefillQuestion={question} />
        </div>
      </div>
    </>
  );
}
