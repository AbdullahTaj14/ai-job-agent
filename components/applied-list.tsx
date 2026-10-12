"use client";

import { useState } from "react";
import { MANUAL_STATUSES, STATUS_LABELS, TRANSITIONS, type ApplicationStatus } from "@/lib/applications/state";
import { createApplications, resolveUnconfirmed, saveApplicationDetails, setApplicationStatus } from "@/lib/actions/applications";
import type { ApplicationView } from "@/lib/data";
import { ActionButton, ActionMessage, Drawer, useAction } from "./client";
import { locationLabel } from "./job-list";
import { Badge, Button, Card, EmptyState, Field, Notice, Select, StatusBadge, Textarea, cx, formatDate, formatDateTime } from "./ui";

export type AppliedEvent = { application_id: string; from_status: string | null; to_status: string; note: string | null; created_at: string };
export type SourceLink = { jobId: string; source: string; url: string | null };

const CONFIRMATION: Record<ApplicationView["confirmation_status"], { label: string; tone: "success" | "info" | "warning" | "neutral" }> = {
  provider_confirmed: { label: "Confirmed by Gmail", tone: "success" },
  page_confirmed: { label: "Confirmed by the site", tone: "success" },
  user_confirmed: { label: "Confirmed by you", tone: "info" },
  unconfirmed: { label: "Unconfirmed", tone: "warning" },
  none: { label: "No confirmation", tone: "neutral" },
};

const FILTERS: { id: string; label: string; statuses: ApplicationStatus[] }[] = [
  { id: "all", label: "All", statuses: [] },
  { id: "applied", label: "Applied", statuses: ["email_sent", "submitted"] },
  { id: "interview", label: "Interview", statuses: ["interview"] },
  { id: "offer", label: "Offer", statuses: ["offer", "hired"] },
  { id: "closed", label: "Closed", statuses: ["rejected", "withdrawn"] },
];

function Details({ app, events, links, gmailAccount, onClose }: { app: ApplicationView; events: AppliedEvent[]; links: SourceLink[]; gmailAccount: string | null; onClose: () => void }) {
  const next = TRANSITIONS[app.status].filter((s) => (MANUAL_STATUSES as readonly string[]).includes(s));
  const [status, setStatus] = useState<string>("");
  const [note, setNote] = useState("");
  const [notes, setNotes] = useState(app.notes ?? "");
  const change = useAction();
  const saveNotes = useAction();
  const evidence = app.confirmation_evidence as Record<string, string | boolean | null | undefined>;
  const gmailLink =
    app.email?.gmail_thread_id && gmailAccount
      ? `https://mail.google.com/mail/u/${encodeURIComponent(gmailAccount)}/#sent/${encodeURIComponent(app.email.gmail_thread_id)}`
      : null;

  return (
    <div className="space-y-5">
      <div className="text-sm">
        <p className="text-muted">
          {app.job.company} · {locationLabel(app.job)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={app.status} />
          <Badge tone={CONFIRMATION[app.confirmation_status].tone}>{CONFIRMATION[app.confirmation_status].label}</Badge>
          <Badge>{app.method === "email" ? "Email" : "Form"}</Badge>
          {app.attempt_number > 1 ? <Badge tone="warning">Attempt {app.attempt_number}</Badge> : null}
        </div>
      </div>

      {app.status === "submission_unconfirmed" ? (
        <Notice tone="warning" title="The result of this attempt is unknown">
          {app.attention_reason ?? "It could not be confirmed automatically."}
          <div className="mt-2 flex flex-wrap gap-2">
            <ActionButton size="sm" action={() => resolveUnconfirmed(app.id, "confirmed")} confirm="Record this as applied? Do this only if you have seen evidence that it went through.">
              It went through
            </ActionButton>
            <ActionButton size="sm" action={() => resolveUnconfirmed(app.id, "not_submitted")} confirm="Record this as not submitted? It will become available to retry.">
              It did not go through
            </ActionButton>
          </div>
        </Notice>
      ) : null}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted">Applied</dt>
        <dd>{app.submitted_at ? formatDateTime(app.submitted_at) : "Not confirmed"}</dd>
        <dt className="text-muted">Approved</dt>
        <dd>{app.approved_at ? formatDateTime(app.approved_at) : "—"}</dd>
        {app.email ? (
          <>
            <dt className="text-muted">Sent to</dt>
            <dd className="break-all">{app.email.recipient}</dd>
            <dt className="text-muted">Subject</dt>
            <dd>{app.email.subject}</dd>
            <dt className="text-muted">Gmail message</dt>
            <dd className="break-all">
              {app.email.gmail_message_id ? (
                <>
                  <span className="font-mono text-xs">{app.email.gmail_message_id}</span>{" "}
                  {gmailLink ? (
                    <a href={gmailLink} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                      Open in Gmail
                    </a>
                  ) : null}
                </>
              ) : (
                "No Gmail id recorded"
              )}
            </dd>
          </>
        ) : null}
        {evidence.confirmationText ? (
          <>
            <dt className="text-muted">Site said</dt>
            <dd>&quot;{String(evidence.confirmationText)}&quot;</dd>
          </>
        ) : null}
        {evidence.reference ? (
          <>
            <dt className="text-muted">Reference</dt>
            <dd className="font-mono text-xs">{String(evidence.reference)}</dd>
          </>
        ) : null}
        {evidence.finalUrl ? (
          <>
            <dt className="text-muted">Final page</dt>
            <dd className="break-all text-xs">{String(evidence.finalUrl)}</dd>
          </>
        ) : null}
        {evidence.reconciled_from_gmail ? (
          <>
            <dt className="text-muted">Verified</dt>
            <dd>Found in your Gmail Sent folder after the send result was lost</dd>
          </>
        ) : null}
        <dt className="text-muted">Listed on</dt>
        <dd className="space-x-3">
          {links.length === 0 ? "—" : null}
          {links.map((l, i) =>
            l.url ? (
              <a key={i} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="capitalize underline underline-offset-4">
                {l.source.replace("_", " ")}
              </a>
            ) : (
              <span key={i} className="capitalize">{l.source.replace("_", " ")}</span>
            ),
          )}
        </dd>
      </dl>

      {next.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="text-xs font-semibold text-muted">Update status</h3>
          <div className="flex flex-wrap items-end gap-2">
            <Select aria-label="New status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-44">
              <option value="">Choose…</option>
              {next.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
            <input
              aria-label="Note (optional)"
              placeholder="Note (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="h-9 min-w-48 flex-1 rounded-md border border-border-strong bg-surface px-3 text-sm"
            />
            <Button disabled={!status || change.pending} onClick={() => change.run(() => setApplicationStatus(app.id, status, note), (r) => r.ok && (setStatus(""), setNote("")))}>
              {change.pending ? "Saving…" : "Update"}
            </Button>
          </div>
          <ActionMessage result={change.result} />
        </div>
      ) : null}

      <div className="border-t border-border pt-4">
        <Field label="Follow-up notes" htmlFor="notes">
          <Textarea id="notes" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Recruiter replies, interview dates, reminders…" />
        </Field>
        <div className="mt-2 flex items-center gap-2">
          <Button disabled={saveNotes.pending} onClick={() => saveNotes.run(() => saveApplicationDetails(app.id, { notes }))}>
            Save notes
          </Button>
          <ActionMessage result={saveNotes.result} />
        </div>
      </div>

      <div className="border-t border-border pt-4">
        <h3 className="text-xs font-semibold text-muted">History</h3>
        <ol className="mt-2 space-y-1.5 text-sm">
          {events.map((e, i) => (
            <li key={i} className="flex flex-wrap gap-x-2">
              <span className="w-28 shrink-0 text-xs text-faint tabular-nums">{formatDateTime(e.created_at)}</span>
              <span>
                {e.from_status ? `${STATUS_LABELS[e.from_status as ApplicationStatus] ?? e.from_status} → ` : ""}
                {STATUS_LABELS[e.to_status as ApplicationStatus] ?? e.to_status}
                {e.note ? <span className="text-muted"> · {e.note}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </div>

      {["email_sent", "submitted", "rejected", "withdrawn", "interview", "offer"].includes(app.status) ? (
        <div className="border-t border-border pt-4">
          <Button
            variant="ghost"
            onClick={async () => {
              if (!window.confirm("You have already applied to this job. Applying twice can count against you with the employer. Start a second application anyway?")) return;
              const r = await createApplications([app.job_id], app.method, true);
              window.alert(r.ok ? `A new ${app.method} application was started. Find it under ${app.method === "email" ? "Email" : "Form"} Applications.` : (r.problems[0]?.message ?? "Could not start a new application."));
              if (r.ok) onClose();
            }}
          >
            Apply again (override duplicate protection)
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function AppliedList({ applications, events, links, gmailAccount }: { applications: ApplicationView[]; events: AppliedEvent[]; links: SourceLink[]; gmailAccount: string | null }) {
  const [filter, setFilter] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const unconfirmed = applications.filter((a) => a.status === "submission_unconfirmed");
  const applied = applications.filter((a) => a.status !== "submission_unconfirmed");
  const active = FILTERS.find((f) => f.id === filter)!;
  const rows = active.statuses.length ? applied.filter((a) => active.statuses.includes(a.status)) : applied;
  const open = applications.find((a) => a.id === openId) ?? null;

  const Row = ({ app }: { app: ApplicationView }) => (
    <li>
      <button type="button" onClick={() => setOpenId(app.id)} className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{app.job.title}</span>
          <span className="block truncate text-sm text-muted">
            {app.job.company} · {locationLabel(app.job)}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-faint">
          <span className="capitalize">{app.job.source.replace("_", " ")}</span>
          <span>· {app.submitted_at ? formatDate(app.submitted_at) : formatDate(app.updated_at)}</span>
          <Badge>{app.method === "email" ? "Email" : "Form"}</Badge>
          <Badge tone={CONFIRMATION[app.confirmation_status].tone}>{CONFIRMATION[app.confirmation_status].label}</Badge>
          <StatusBadge status={app.status} />
        </span>
      </button>
    </li>
  );

  return (
    <div className="space-y-5">
      {unconfirmed.length > 0 ? (
        <Card>
          <div className="px-4 py-3">
            <h2 className="text-sm font-semibold text-warning">Awaiting confirmation ({unconfirmed.length})</h2>
            <p className="text-xs text-muted">These attempts may or may not have gone through. They are not retried until you say what happened.</p>
          </div>
          <ul className="divide-y divide-border border-t border-border">
            {unconfirmed.map((app) => (
              <Row key={app.id} app={app} />
            ))}
          </ul>
        </Card>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2" role="tablist" aria-label="Filter by status">
          {FILTERS.map((f) => {
            const count = f.statuses.length ? applied.filter((a) => f.statuses.includes(a.status)).length : applied.length;
            return (
              <button
                key={f.id}
                role="tab"
                aria-selected={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={cx("rounded-md px-2.5 py-1 text-sm", filter === f.id ? "bg-surface-2 font-medium" : "text-muted hover:text-text")}
              >
                {f.label} <span className="tabular-nums text-faint">{count}</span>
              </button>
            );
          })}
        </div>
        {rows.length === 0 ? (
          <div className="p-4">
            <EmptyState title={applied.length === 0 ? "No applications yet" : "Nothing in this view"}>
              {applied.length === 0 ? "Applications appear here once Gmail confirms an email was sent or a site confirms a form was received." : undefined}
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((app) => (
              <Row key={app.id} app={app} />
            ))}
          </ul>
        )}
      </Card>

      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.job.title ?? "Application"} wide>
        {open ? (
          <Details
            key={`${open.id}:${open.updated_at}`}
            app={open}
            events={events.filter((e) => e.application_id === open.id)}
            links={links.filter((l) => l.jobId === open.job_id)}
            gmailAccount={gmailAccount}
            onClose={() => setOpenId(null)}
          />
        ) : null}
      </Drawer>
    </div>
  );
}
