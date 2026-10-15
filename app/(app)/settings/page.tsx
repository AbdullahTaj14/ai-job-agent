import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signOut } from "@/app/(auth)/actions";
import { AutomationControls } from "@/components/automation-controls";
import { ActionButton } from "@/components/client";
import { AutomationForm, DeleteAccount, SourcesPanel, TargetsForm, type GlobalSourceInfo } from "@/components/settings-forms";
import { Badge, Card, Notice, PageHeader, buttonClass, formatDateTime } from "@/components/ui";
import { disconnectGmailAction } from "@/lib/actions/settings";
import { getContext, getGmailConnection, getSources } from "@/lib/data";
import { GMAIL_SCOPES } from "@/lib/email/gmail";
import { env, getSetupStatus } from "@/lib/env";
import { GLOBAL_PROVIDERS, getAdapter } from "@/lib/jobs/sources";
import { CandidateProfileSchema } from "@/lib/resume/schema";

export const metadata: Metadata = { title: "Settings" };

const GMAIL_MESSAGES: Record<string, { tone: "success" | "danger" | "warning"; text: string }> = {
  connected: { tone: "success", text: "Gmail is connected." },
  denied: { tone: "warning", text: "Access was not granted, so Gmail was not connected." },
  state_mismatch: { tone: "danger", text: "The sign-in attempt could not be verified. Please start again from this page." },
  no_refresh_token: { tone: "danger", text: "Google did not return long-term access. Remove this app under your Google account's third-party access, then connect again." },
  scope_missing: { tone: "danger", text: "Permission to send email was not granted. Gmail was not connected." },
  not_configured: { tone: "warning", text: "Google OAuth is not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)." },
  no_encryption_key: { tone: "warning", text: "TOKEN_ENCRYPTION_KEY is not set, so tokens could not be stored safely. Nothing was connected." },
  bad_secret: { tone: "danger", text: "Google rejected the client secret. Create a new secret for your OAuth client in Google Cloud, put it in GOOGLE_CLIENT_SECRET, restart the app and connect again." },
  redirect_mismatch: { tone: "danger", text: "Google rejected the redirect address. Add this app's /api/integrations/gmail/callback address to the OAuth client's authorised redirect URIs." },
  error: { tone: "danger", text: "Gmail could not be connected. Please try again." },
};

const FEED_DESCRIPTIONS: Record<string, string> = {
  adzuna: "Keyword search by country (North America, Europe, India, APAC). Links lead to the employer's site.",
  jooble: "Keyword search by country and city, including the GCC and Middle East.",
  himalayas: "Remote roles, searched by your role titles. Each listing says which countries it is open to.",
  hn_hiring: "The monthly Hacker News hiring thread: technology roles posted by the employers themselves, many with an address to apply to by email.",
  jobicy: "Remote roles, searched by your role titles.",
  remoteok: "Remote roles across tech, design and marketing, with stated pay on many.",
  weworkremotely: "Remote roles from the newest listings in every category.",
  workingnomads: "Remote roles, the newest listings across development, design, support and marketing.",
  themuse: "A large US-focused board of on-site and remote roles, read by the job categories your role titles fit.",
  remotive: "Remote roles worldwide. Polled at most every few hours, as their terms ask.",
  arbeitnow: "Mostly Germany and wider Europe.",
};

function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card className="scroll-mt-6 px-5 py-5">
      <div id={id} className="scroll-mt-6">
        <h2 className="text-sm font-semibold">{title}</h2>
        {description ? <p className="mt-0.5 max-w-2xl text-sm text-muted">{description}</p> : null}
        <div className="mt-4">{children}</div>
      </div>
    </Card>
  );
}

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const ctx = await getContext();
  const [sources, gmail, params] = await Promise.all([getSources(ctx), getGmailConnection(ctx), searchParams]);
  const gmailMessage = typeof params.gmail === "string" ? GMAIL_MESSAGES[params.gmail] : undefined;
  const setup = getSetupStatus();
  const googleReady = setup.find((s) => s.key === "google")?.configured ?? false;
  const llmReady = setup.find((s) => s.key === "llm")?.configured ?? false;

  const profile = ctx.profile ? CandidateProfileSchema.safeParse(ctx.profile.profile) : null;
  const suggestedRoles = profile?.success
    ? [profile.data.headline.value, ...profile.data.search.alternative_titles.map((t) => t.title)].filter(Boolean)
    : [];

  const globals: GlobalSourceInfo[] = GLOBAL_PROVIDERS.map((provider) => {
    const adapter = getAdapter(provider)!;
    return { provider, label: adapter.label, unavailable: adapter.unavailableReason({}), description: FEED_DESCRIPTIONS[provider] ?? "" };
  });
  const canVerify = gmail?.scopes.includes(GMAIL_SCOPES.metadata) ?? false;

  return (
    <>
      <PageHeader title="Settings" description="Where to search, how to apply, and the limits the agent must stay within." />
      <div className="space-y-5">
        <Section id="targets" title="Search preferences" description="Target countries and cities, roles, filters and the default posting-date range.">
          <TargetsForm prefs={ctx.prefs} suggestedRoles={suggestedRoles} />
        </Section>

        <Section id="sources" title="Job sources" description="Jobs are only ever read from the sources you turn on here. A source that fails is reported and does not stop the others.">
          <SourcesPanel sources={sources} globals={globals} />
        </Section>

        <Section
          id="gmail"
          title="Gmail"
          description="Application emails are sent from your own account through Google's official API, so they appear in your Sent folder. The app never sees your password."
        >
          {gmailMessage ? (
            <div className="mb-4">
              <Notice tone={gmailMessage.tone}>{gmailMessage.text}</Notice>
            </div>
          ) : null}
          {gmail ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{gmail.account_identity}</span>
                <Badge tone={gmail.status === "connected" ? "success" : "danger"}>{gmail.status === "connected" ? "Connected" : "Needs reconnecting"}</Badge>
                <span className="text-xs text-muted">since {formatDateTime(gmail.connected_at)}</span>
              </div>
              {gmail.last_error ? <Notice tone="danger">{gmail.last_error}</Notice> : null}
              <ul className="space-y-1 text-sm text-muted">
                <li>Send email on your behalf: <span className="text-text">granted</span></li>
                <li>
                  See headers of your sent mail (to confirm uncertain sends and show the Sent view):{" "}
                  <span className="text-text">{canVerify ? "granted" : "not granted"}</span>
                </li>
                <li>Read message bodies or your inbox: <span className="text-text">never requested</span></li>
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <a href="/api/integrations/gmail/start" className={buttonClass("secondary")}>Reconnect</a>
                {!canVerify ? (
                  <a href="/api/integrations/gmail/start?verify=1" className={buttonClass("secondary")}>Reconnect with sent-mail verification</a>
                ) : null}
                <ActionButton variant="danger" action={disconnectGmailAction} confirm="Disconnect Gmail and revoke this app's access?">
                  Disconnect
                </ActionButton>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {!googleReady ? (
                <Notice tone="warning" title="Google OAuth is not configured yet">
                  Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server (see docs/INTEGRATIONS.md). Until then, emails can be drafted and reviewed but not sent.
                </Notice>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <a href="/api/integrations/gmail/start" className={buttonClass("primary")} aria-disabled={!googleReady}>Connect Gmail (send only)</a>
                <a href="/api/integrations/gmail/start?verify=1" className={buttonClass("secondary")} aria-disabled={!googleReady}>Connect with sent-mail verification</a>
              </div>
              <p className="max-w-2xl text-xs text-faint">
                &quot;Send only&quot; asks for the single permission needed to send. The second option additionally lets the agent read the headers (never the
                content) of your sent mail, which it uses to check whether a message really went out when Gmail&apos;s answer was lost.
              </p>
            </div>
          )}
        </Section>

        <Section id="automation" title="Automation and limits" description="Applied by the server before every single send or submission.">
          <div className="mb-5 max-w-xs">
            <AutomationControls paused={ctx.prefs.automation_paused} stopped={ctx.prefs.emergency_stop} />
          </div>
          <AutomationForm prefs={ctx.prefs} defaultModel={env.llmModel} />
        </Section>

        <Section id="ai" title="AI provider" description="Used for resume analysis, match explanations, and email and cover-letter drafts.">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Provider: <span className="font-medium">{ctx.prefs.llm_provider ?? env.llmProvider}</span></span>
            <span>Model: <span className="font-medium">{ctx.prefs.llm_model ?? env.llmModel}</span></span>
            <Badge tone={llmReady ? "success" : "warning"}>{llmReady ? "Configured" : "No API key on the server"}</Badge>
          </div>
          <p className="mt-2 max-w-2xl text-xs text-faint">
            The provider and its key are set on the server (LLM_PROVIDER, LLM_MODEL, {env.llmKeyVariable}). You can override the model for your account under
            Automation and limits. Keys are never shown here or sent to the browser.
          </p>
        </Section>

        <Section id="privacy" title="Privacy and data" description="Your resume, profile, applications and connected account belong to you.">
          <div className="space-y-5">
            <div>
              <a href="/api/export" className={buttonClass("secondary")}>Export my data (JSON)</a>
              <p className="mt-1.5 text-xs text-faint">Everything stored about you, except OAuth tokens, which are never readable outside the server.</p>
            </div>
            <div className="border-t border-border pt-4">
              <p className="mb-2 text-sm font-medium">Delete account</p>
              <p className="mb-3 max-w-2xl text-xs text-muted">
                Permanently removes your resumes, profile, preferences, applications, email drafts and history, and revokes Gmail access. This cannot be undone.
              </p>
              <DeleteAccount />
            </div>
            <form action={signOut} className="border-t border-border pt-4">
              <button type="submit" className={buttonClass("secondary")}>Sign out</button>
              <span className="ml-3 text-xs text-muted">{ctx.user.email}</span>
            </form>
          </div>
        </Section>
      </div>
    </>
  );
}
