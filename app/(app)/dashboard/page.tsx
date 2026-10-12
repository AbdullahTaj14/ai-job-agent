import type { Metadata } from "next";
import Link from "next/link";
import { DiscoveryPanel } from "@/components/discovery-panel";
import { Card, Notice, PageHeader, Stat } from "@/components/ui";
import { getDashboardStats, getLatestDiscoveryRun, getSources, requireOnboarded } from "@/lib/data";
import type { DailyUsage } from "@/lib/db/types";

export const metadata: Metadata = { title: "Dashboard" };

function UsageRow({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted">
          {used} / {limit === null ? "no limit set" : limit}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={`${label} used today`} aria-valuemin={0} aria-valuemax={limit ?? undefined} aria-valuenow={used}>
        <div className="h-full rounded-full bg-text" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function DailyUsageCard({ usage }: { usage: DailyUsage }) {
  return (
    <Card className="space-y-4 px-4 py-4">
      <div>
        <h2 className="text-sm font-semibold">Today&apos;s usage</h2>
        <p className="mt-0.5 text-xs text-muted">
          Counted in {usage.timezone}. Includes confirmed, in-flight and unconfirmed attempts; failed attempts are not counted.
        </p>
      </div>
      <UsageRow label="Email applications" used={usage.email_used} limit={usage.daily_email_limit} />
      <UsageRow label="Form applications" used={usage.form_used} limit={usage.daily_form_limit} />
      <UsageRow label="Combined" used={usage.email_used + usage.form_used} limit={usage.daily_combined_limit} />
      <p className="text-xs text-faint">
        With no limit set, provider safety caps still apply. Change limits in <Link href="/settings#automation" className="underline">Settings</Link>.
      </p>
    </Card>
  );
}

export default async function DashboardPage() {
  const ctx = await requireOnboarded();
  const [stats, run, sources] = await Promise.all([getDashboardStats(ctx), getLatestDiscoveryRun(ctx), getSources(ctx)]);
  const activeSources = sources.filter((s) => s.active).length;
  const blockedReason = ctx.prefs.emergency_stop
    ? "Emergency stop is on."
    : activeSources === 0
      ? "Every job source is switched off. Turn at least one on in Settings."
      : undefined;

  return (
    <>
      <PageHeader title="Dashboard" description="Every number below is counted from your saved records." />

      {ctx.prefs.emergency_stop ? (
        <div className="mb-5">
          <Notice tone="danger" title="Emergency stop is on">
            Nothing will be sent or submitted until you clear it from the sidebar or Settings.
          </Notice>
        </div>
      ) : null}

      <div className="mb-5">
        <DiscoveryPanel initialRun={run} canRun={!blockedReason} blockedReason={blockedReason} />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Jobs discovered" value={stats.total_discovered} />
        <Stat label="New matches (7 days)" value={stats.new_matching} hint="Meets your minimum score, not yet applied" />
        <Stat label="Saved" value={stats.saved} />
        <Stat label="Ready to apply" value={stats.ready_to_apply} hint={stats.in_progress ? `${stats.in_progress} in progress` : undefined} />
        <Stat label="Emails sent" value={stats.emails_sent} hint="Confirmed by Gmail or by you" />
        <Stat label="Forms submitted" value={stats.forms_submitted} hint="Confirmed by the site or by you" />
        <Stat label="Awaiting confirmation" value={stats.awaiting_confirmation} tone={stats.awaiting_confirmation ? "warning" : undefined} />
        <Stat label="Failed" value={stats.failed} tone={stats.failed ? "danger" : undefined} hint={stats.needs_attention ? `${stats.needs_attention} need attention` : undefined} />
        <Stat label="Interviews" value={stats.interviews} />
        <Stat label="Offers" value={stats.offers} />
        <Stat label="Applied this week" value={stats.applications_this_week} />
        <Stat label="Active sources" value={activeSources} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <DailyUsageCard usage={stats.usage} />
        <Card className="px-4 py-4">
          <h2 className="text-sm font-semibold">Next steps</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {stats.awaiting_confirmation > 0 ? (
              <li>
                <Link href="/applied" className="underline underline-offset-4">Resolve {stats.awaiting_confirmation} unconfirmed result{stats.awaiting_confirmation === 1 ? "" : "s"}</Link>
                <span className="text-muted"> so they are not left in doubt.</span>
              </li>
            ) : null}
            {stats.needs_attention + stats.failed > 0 ? (
              <li>
                <span className="text-muted">{stats.needs_attention + stats.failed} application{stats.needs_attention + stats.failed === 1 ? " needs" : "s need"} attention in </span>
                <Link href="/email-applications" className="underline underline-offset-4">Email</Link>
                <span className="text-muted"> or </span>
                <Link href="/form-applications" className="underline underline-offset-4">Form Applications</Link>.
              </li>
            ) : null}
            {stats.total_discovered === 0 ? (
              <li className="text-muted">Run a search above to find your first matches.</li>
            ) : (
              <li>
                <Link href="/search" className="underline underline-offset-4">Review your matches</Link>
                <span className="text-muted"> and queue the ones worth applying to.</span>
              </li>
            )}
            {stats.ready_to_apply > 0 ? <li className="text-muted">{stats.ready_to_apply} ready to be approved in a batch.</li> : null}
          </ul>
        </Card>
      </div>
    </>
  );
}
