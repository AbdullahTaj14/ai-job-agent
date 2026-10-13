"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createBatch, markReady, returnToReview, saveEmailDraft, setApplicationStatus } from "@/lib/actions/applications";
import type { ApplicationView } from "@/lib/data";
import type { ResumeRow } from "@/lib/db/types";
import { ActionButton, ActionMessage, Drawer, useAction } from "./client";
import { locationLabel } from "./job-list";
import { Badge, Button, Card, EmptyState, Field, Input, Notice, ScoreBadge, Select, StatusBadge, Textarea, cx, formatDate } from "./ui";

const TABS = [
  { id: "review", label: "To review", statuses: ["needs_review"] },
  { id: "ready", label: "Ready", statuses: ["ready_to_apply"] },
  { id: "progress", label: "In progress", statuses: ["queued", "sending"] },
  { id: "attention", label: "Needs attention", statuses: ["failed", "needs_attention", "submission_unconfirmed"] },
] as const;

/** A recipient counts as verified only if it is exactly the address the posting published for applications. */
export function recipientVerified(app: ApplicationView): boolean {
  return (
    app.job.contact_email_status === "listed_in_posting" &&
    Boolean(app.email?.recipient) &&
    app.email!.recipient.trim().toLowerCase() === (app.job.contact_email ?? "").toLowerCase()
  );
}

const hasDraft = (app: ApplicationView) => Boolean(app.email?.subject.trim() && app.email?.body.trim());
const hasRecipient = (app: ApplicationView) => Boolean(app.email?.recipient?.trim());

const RECIPIENT_FILTERS = [
  { id: "all", label: "All" },
  { id: "with", label: "With email address" },
  { id: "without", label: "No email address" },
] as const;
type RecipientFilter = (typeof RECIPIENT_FILTERS)[number]["id"];

const matchesRecipient = (app: ApplicationView, filter: RecipientFilter) => filter === "all" || hasRecipient(app) === (filter === "with");

function EmailEditor({ app, resumes, onClose }: { app: ApplicationView; resumes: ResumeRow[]; onClose: () => void }) {
  const router = useRouter();
  const [recipient, setRecipient] = useState(app.email?.recipient ?? "");
  const [subject, setSubject] = useState(app.email?.subject ?? "");
  const [body, setBody] = useState(app.email?.body ?? "");
  const [resumeId, setResumeId] = useState(app.email?.attachment_resume_id ?? app.resume_id ?? "");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  const save = useAction();
  const ready = useAction();

  const editable = ["needs_review", "ready_to_apply", "failed", "needs_attention"].includes(app.status) && app.email?.send_status !== "sent";
  const verified = app.job.contact_email_status === "listed_in_posting" && recipient.trim().toLowerCase() === (app.job.contact_email ?? "").toLowerCase();
  const draft = () => ({ recipient, subject, body, attachmentResumeId: resumeId || null });

  async function generate() {
    setGenerating(true);
    setGenError(null);
    try {
      const res = await fetch(`/api/applications/${app.id}/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "email" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not generate the email.");
      setSubject(data.subject);
      setBody(data.body);
      setWarnings(data.warnings ?? []);
      setNotice(data.notice ?? null);
      router.refresh();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : "Could not generate the email.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="text-sm">
        <p className="text-muted">
          {app.job.company} · {locationLabel(app.job)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={app.status} />
          {app.score !== null ? <ScoreBadge score={app.score} hasGaps={app.missing.length > 0} /> : null}
          <span className="text-xs text-faint">{app.job.posted_at ? `Posted ${formatDate(app.job.posted_at)}` : "Posting date unknown"}</span>
        </div>
      </div>

      {app.attention_reason ? <Notice tone={app.status === "failed" ? "danger" : "warning"}>{app.attention_reason}</Notice> : null}
      {app.missing.length > 0 ? (
        <Notice tone="warning" title="Stated requirements you may not meet">
          {app.missing.join(" · ")}
        </Notice>
      ) : null}

      <Field
        label="Recipient"
        htmlFor="rcp"
        hint={
          app.job.contact_email_evidence ? (
            <>From the posting: &quot;{app.job.contact_email_evidence}&quot;</>
          ) : (
            "This posting did not publish an application address."
          )
        }
      >
        <div className="flex items-center gap-2">
          <Input id="rcp" type="email" value={recipient} disabled={!editable} onChange={(e) => setRecipient(e.target.value)} />
          <Badge tone={verified ? "success" : "warning"}>{verified ? "Verified" : "Unverified"}</Badge>
        </div>
      </Field>
      <Field label="Subject" htmlFor="sbj">
        <Input id="sbj" value={subject} disabled={!editable} onChange={(e) => setSubject(e.target.value)} />
      </Field>
      <Field label="Message" htmlFor="bdy" hint={`${body.trim() ? body.trim().split(/\s+/).length : 0} words. Sent as plain text.`}>
        <Textarea id="bdy" rows={14} value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} />
      </Field>
      <Field label="Resume to attach" htmlFor="att">
        <Select id="att" value={resumeId} disabled={!editable} onChange={(e) => setResumeId(e.target.value)}>
          <option value="">Choose a resume</option>
          {resumes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.original_filename}
              {r.is_default ? " (default)" : ""}
            </option>
          ))}
        </Select>
      </Field>

      {warnings.length > 0 ? (
        <Notice tone="warning" title="Check this draft against your resume">
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {genError ? <Notice tone="danger">{genError}</Notice> : null}
      {notice ? <Notice tone="info">{notice}</Notice> : null}

      {editable ? (
        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={save.pending} onClick={() => save.run(() => saveEmailDraft(app.id, draft()))}>
              {save.pending ? "Saving…" : "Save draft"}
            </Button>
            <Button disabled={generating} onClick={generate}>
              {generating ? "Writing…" : hasDraft(app) || body ? "Write it again" : "Write the email"}
            </Button>
            <ActionMessage result={save.result} />
          </div>
          {!verified ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
              <span>I have checked this address myself and want to send to it, even though the posting did not publish it as the application address.</span>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={ready.pending || (!verified && !ack)}
              onClick={() =>
                ready.run(async () => {
                  // Save first so "ready" always refers to exactly what is on screen.
                  const saved = await saveEmailDraft(app.id, draft());
                  if (!saved.ok) return saved;
                  return markReady([app.id], !verified && ack);
                }, (r) => r.ok && onClose())
              }
            >
              {ready.pending ? "Checking…" : "Save and mark ready"}
            </Button>
            {app.status === "ready_to_apply" ? (
              <ActionButton variant="ghost" action={() => returnToReview(app.id)}>
                Back to review
              </ActionButton>
            ) : null}
            <ActionButton variant="ghost" action={() => setApplicationStatus(app.id, "withdrawn")} confirm="Withdraw this application and move it to Trash? It will not be sent." onDone={(r) => r.ok && onClose()}>
              Move to Trash
            </ActionButton>
            <ActionMessage result={ready.result} />
          </div>
        </div>
      ) : (
        <Notice tone="info">This email is {app.email?.send_status === "sent" ? "sent" : "queued or in progress"} and can no longer be edited.</Notice>
      )}

      {app.job.description_text ? (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-xs font-semibold text-muted">Job description</summary>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{app.job.description_text}</p>
        </details>
      ) : null}
    </div>
  );
}

export function EmailQueue({ applications, resumes, canGenerate }: { applications: ApplicationView[]; resumes: ResumeRow[]; canGenerate: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>(() => (applications.some((a) => a.status === "needs_review") ? "review" : applications.some((a) => a.status === "ready_to_apply") ? "ready" : "review"));
  const [recipientFilter, setRecipientFilter] = useState<RecipientFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; template: number; failed: string[] } | null>(null);
  const [routing, setRouting] = useState<{ done: number; total: number; form: number; manual: number; unavailable: number; failed: string[] } | null>(null);
  const bulk = useAction();

  const current = TABS.find((t) => t.id === tab)!;
  const inTab = applications.filter((a) => (current.statuses as readonly string[]).includes(a.status));
  const rows = inTab.filter((a) => matchesRecipient(a, recipientFilter));
  const open = applications.find((a) => a.id === openId) ?? null;
  const chosen = rows.filter((a) => selected.has(a.id));
  const switchTab = (id: typeof tab) => {
    setTab(id);
    setSelected(new Set());
    bulk.clear();
  };
  // The selection is cleared with the filter, so an action never reaches rows that are no longer shown.
  const switchRecipientFilter = (id: RecipientFilter) => {
    setRecipientFilter(id);
    setSelected(new Set());
    bulk.clear();
  };

  /** One request per email, two at a time. The counter advances only when a draft has really been written. */
  async function generateSelected() {
    const targets = chosen.map((a) => a.id);
    const state = { done: 0, total: targets.length, template: 0, failed: [] as string[] };
    setProgress({ ...state });
    const queue = [...targets];
    const work = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        try {
          const res = await fetch(`/api/applications/${id}/generate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: "email" }),
          });
          const data = (await res.json().catch(() => ({}))) as { error?: string; source?: string };
          if (!res.ok) state.failed.push(data.error ?? "Generation failed");
          else if (data.source === "template") state.template++;
        } catch {
          state.failed.push("The request did not complete");
        }
        state.done++;
        setProgress({ ...state });
      }
    };
    await Promise.all([work(), work()]);
    router.refresh();
  }

  /**
   * For applications with no address: follows each listing to the employer's own
   * application page, one at a time so the job board is not hammered. Those that
   * turn out to be forms move to Form Applications.
   */
  async function findRoutes() {
    const targets = chosen.filter((a) => !hasRecipient(a)).map((a) => a.id);
    const state = { done: 0, total: targets.length, form: 0, manual: 0, unavailable: 0, failed: [] as string[] };
    setRouting({ ...state });
    for (const id of targets) {
      try {
        const res = await fetch(`/api/applications/${id}/resolve`, { method: "POST" });
        const data = (await res.json().catch(() => ({}))) as { outcome?: string; error?: string };
        if (!res.ok) state.failed.push(data.error ?? "The check failed");
        else if (data.outcome === "form") state.form++;
        else if (data.outcome === "manual") state.manual++;
        else if (data.outcome === "unavailable") state.unavailable++;
      } catch {
        state.failed.push("The request did not complete");
      }
      state.done++;
      setRouting({ ...state });
    }
    setSelected(new Set());
    router.refresh();
  }

  const unverifiedChosen = chosen.filter((a) => !recipientVerified(a));
  const noAddressChosen = chosen.filter((a) => !hasRecipient(a));
  const generating = progress !== null && progress.done < progress.total;
  const finding = routing !== null && routing.done < routing.total;

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2" role="tablist" aria-label="Application status">
        {TABS.map((t) => {
          const count = applications.filter((a) => (t.statuses as readonly string[]).includes(a.status) && matchesRecipient(a, recipientFilter)).length;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => switchTab(t.id)}
              className={cx("rounded-md px-2.5 py-1 text-sm", tab === t.id ? "bg-surface-2 font-medium" : "text-muted hover:text-text")}
            >
              {t.label} <span className="tabular-nums text-faint">{count}</span>
            </button>
          );
        })}
      </div>

      {inTab.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-2" role="group" aria-label="Filter by recipient">
          <span className="mr-1 text-xs font-medium text-muted">Recipient</span>
          {RECIPIENT_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={recipientFilter === f.id}
              onClick={() => switchRecipientFilter(f.id)}
              className={cx("rounded-md border px-2 py-1 text-xs", recipientFilter === f.id ? "border-text bg-text text-bg" : "border-border-strong text-muted hover:text-text")}
            >
              {f.label} <span className="tabular-nums">{inTab.filter((a) => matchesRecipient(a, f.id)).length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {rows.length > 0 && (tab === "review" || tab === "ready") ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 text-sm">
          <label className="inline-flex items-center gap-1.5 text-muted">
            <input
              type="checkbox"
              aria-label="Select all in this list"
              checked={selected.size === rows.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((a) => a.id)) : new Set())}
              className="size-4 accent-[var(--accent)]"
            />
            {selected.size ? `${selected.size} selected` : "Select all"}
          </label>
          {tab === "review" ? (
            <>
              <Button
                size="sm"
                disabled={noAddressChosen.length === 0 || finding || generating}
                title="Follows each listing to the employer's own application page. Nothing is filled in or submitted."
                onClick={findRoutes}
              >
                {finding ? `Checking ${routing!.done} of ${routing!.total}…` : `Find how to apply${noAddressChosen.length ? ` (${noAddressChosen.length})` : ""}`}
              </Button>
              <Button size="sm" disabled={chosen.length === 0 || generating || finding} title={!canGenerate ? "No AI provider is configured, so drafts use the standard template" : undefined} onClick={generateSelected}>
                {generating ? `Writing ${progress!.done} of ${progress!.total}…` : `Write ${chosen.length || ""} email${chosen.length === 1 ? "" : "s"}`}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={chosen.length === 0 || bulk.pending}
                onClick={() => {
                  // Unverified recipients need a deliberate per-email acknowledgement, so they are left for individual review.
                  const verified = chosen.filter(recipientVerified).map((a) => a.id);
                  if (verified.length === 0) return bulk.run(async () => ({ ok: false, error: "All selected emails have unverified recipients. Open each one to review and acknowledge it." }));
                  bulk.run(() => markReady(verified), (r) => r.ok && setSelected(new Set()));
                }}
              >
                Mark ready
              </Button>
              {unverifiedChosen.length > 0 ? <span className="text-xs text-warning">{unverifiedChosen.length} with unverified recipients must be opened individually.</span> : null}
            </>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={chosen.length === 0 || bulk.pending}
              onClick={() => bulk.run(() => createBatch("email", chosen.map((a) => a.id)), (r) => r.ok && setSelected(new Set()))}
            >
              Create batch for review ({chosen.length})
            </Button>
          )}
          <ActionMessage result={bulk.result} />
        </div>
      ) : null}

      {routing && !finding ? (
        <div className="border-b border-border px-4 py-2.5">
          <Notice tone={routing.form ? "success" : "warning"} title={`Checked ${routing.total} application${routing.total === 1 ? "" : "s"} with no email address`}>
            <ul className="mt-1 list-disc pl-5">
              {routing.form ? (
                <li>
                  {routing.form} take applications through an online form and moved to{" "}
                  <Link href="/form-applications" className="underline">
                    Form Applications
                  </Link>
                  , where the agent can fill them in.
                </li>
              ) : null}
              {routing.manual ? <li>{routing.manual} use a system that needs an account or blocks automation. Each one now says so; open the posting to apply.</li> : null}
              {routing.unavailable ? <li>{routing.unavailable} are on job boards that do not show automated tools where the employer takes applications.</li> : null}
              {routing.failed.length ? <li>{routing.failed.length} could not be checked: {[...new Set(routing.failed)].join("; ")}</li> : null}
            </ul>
          </Notice>
        </div>
      ) : null}

      {progress && !generating ? (
        <div className="border-b border-border px-4 py-2.5">
          <Notice tone={progress.failed.length ? "warning" : "success"}>
            {progress.total - progress.failed.length} draft{progress.total - progress.failed.length === 1 ? "" : "s"} written.
            {progress.template ? ` ${progress.template} use the standard template built from your profile, because the AI was not available.` : ""}
            {progress.failed.length ? ` ${progress.failed.length} failed: ${[...new Set(progress.failed)].join("; ")}` : " Open each one to review it before marking it ready."}
          </Notice>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="p-4">
          {inTab.length > 0 ? (
            <EmptyState title={recipientFilter === "with" ? "None of these have an email address" : "All of these have an email address"}>
              Choose &quot;All&quot; above to see the {inTab.length} application{inTab.length === 1 ? "" : "s"} in this list.
            </EmptyState>
          ) : (
            <EmptyState title={applications.length === 0 ? "No email applications yet" : `Nothing ${current.label.toLowerCase()}`}>
              {applications.length === 0
                ? "Prepare applications from the eligible jobs above, or add email-method jobs from Job Search."
                : tab === "ready"
                  ? "Review drafts and mark them ready to build a batch."
                  : undefined}
            </EmptyState>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((app) => (
            <li key={app.id} className="flex items-start gap-3 px-4 py-3">
              {tab === "review" || tab === "ready" ? (
                <input
                  type="checkbox"
                  aria-label={`Select ${app.job.title} at ${app.job.company}`}
                  checked={selected.has(app.id)}
                  onChange={() =>
                    setSelected((s) => {
                      const next = new Set(s);
                      if (next.has(app.id)) next.delete(app.id);
                      else next.add(app.id);
                      return next;
                    })
                  }
                  className="mt-1.5 size-4 accent-[var(--accent)]"
                />
              ) : null}
              {app.score !== null ? <ScoreBadge score={app.score} hasGaps={app.missing.length > 0} /> : null}
              <button type="button" onClick={() => setOpenId(app.id)} className="min-w-0 flex-1 rounded text-left">
                <span className="block truncate text-sm font-medium">{app.job.title}</span>
                <span className="block truncate text-sm text-muted">
                  {app.job.company} · {locationLabel(app.job)}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-faint">
                  <StatusBadge status={app.status} />
                  <span>{app.email?.recipient || "No recipient"}</span>
                  <Badge tone={recipientVerified(app) ? "success" : "warning"}>{recipientVerified(app) ? "Verified" : "Unverified"}</Badge>
                  <span>· {app.job.posted_at ? `Posted ${formatDate(app.job.posted_at)}` : "Posting date unknown"}</span>
                  <span className="capitalize">· {app.job.source.replace("_", " ")}</span>
                </span>
                <span className="mt-1 block truncate text-xs text-muted">
                  {hasDraft(app) ? `${app.email!.subject} — ${app.email!.body.replace(/\s+/g, " ").slice(0, 110)}` : "No draft yet"}
                </span>
                {app.attention_reason ? <span className="mt-1 block text-xs text-warning">{app.attention_reason}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}

      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.job.title ?? "Application"} wide>
        {open ? <EmailEditor key={`${open.id}:${open.email?.subject}:${open.updated_at}`} app={open} resumes={resumes} onClose={() => setOpenId(null)} /> : null}
      </Drawer>
    </Card>
  );
}
