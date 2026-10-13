"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createBatch, markReady, resolveUnconfirmed, returnToReview, saveApplicationDetails, setApplicationStatus } from "@/lib/actions/applications";
import { saveAnswer } from "@/lib/actions/settings";
import type { ApplicationView } from "@/lib/data";
import type { FormRunRow, ResumeRow } from "@/lib/db/types";
import { ActionButton, ActionMessage, Drawer, useAction } from "./client";
import { locationLabel } from "./job-list";
import { Badge, Button, Card, EmptyState, Field, Input, Notice, ScoreBadge, Select, StatusBadge, Textarea, cx, formatDateTime } from "./ui";

const TABS = [
  { id: "review", label: "To review", statuses: ["needs_review"] },
  { id: "ready", label: "Ready", statuses: ["ready_to_apply"] },
  { id: "progress", label: "In progress", statuses: ["queued", "submitting"] },
  { id: "attention", label: "Needs attention", statuses: ["failed", "needs_attention", "submission_unconfirmed"] },
] as const;

type Missing = { label: string; kind: string; questionKey: string; reason: string; sensitive: boolean; options?: string[] };
type Mapped = { label: string; type: string; required: boolean; kind: string; status: string; source: string | null; value: string | null; reason: string | null };

const GENERAL_KINDS = ["salary", "notice_period", "availability", "relocation", "referral_source", "address", "postal_code", "city", "region"];

function readinessOf(run: FormRunRow | null): { label: string; tone: "neutral" | "success" | "warning" | "danger" } {
  if (!run) return { label: "Form not checked yet", tone: "neutral" };
  const missing = (run.missing_fields as Missing[]).length;
  switch (run.run_status) {
    case "running":
      return { label: "Checking form…", tone: "neutral" };
    case "preflight_ready":
      return { label: "Form checked: ready", tone: "success" };
    case "preflight_blocked":
      return { label: missing ? `${missing} question${missing === 1 ? "" : "s"} need your answer` : "Form checked: blocked", tone: "warning" };
    case "submitted":
      return { label: "Submitted", tone: "success" };
    case "unconfirmed":
      return { label: "Result unconfirmed", tone: "warning" };
    case "needs_attention":
      return { label: missing ? `${missing} question${missing === 1 ? "" : "s"} need your answer` : "Blocked: needs you", tone: "warning" };
    default:
      return { label: "Last run failed", tone: "danger" };
  }
}

/** Lets the user answer one question the form asked. The answer goes into the answer bank, approved by them. */
function AnswerQuestion({ item }: { item: Missing }) {
  const [answer, setAnswer] = useState("");
  const general = GENERAL_KINDS.includes(item.kind);
  const [scope, setScope] = useState<"exact" | "general">(general ? "general" : "exact");
  const { pending, result, run } = useAction();
  const fileOnly = item.kind === "additional_document" || item.kind === "resume";

  return (
    <li className="rounded-md border border-border p-3">
      <p className="text-sm font-medium">
        {item.label || item.kind} {item.sensitive ? <Badge tone="warning">Your declaration</Badge> : null}
      </p>
      <p className="mt-0.5 text-xs text-muted">{item.reason}</p>
      {fileOnly ? null : item.kind === "cover_letter" ? (
        <p className="mt-1 text-xs text-muted">Write or generate a cover letter above, then check the form again.</p>
      ) : (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveAnswer({ question: item.label, generalKey: (scope === "general" ? item.kind : "") as "", answer, sensitive: item.sensitive }));
          }}
        >
          {item.options?.length ? (
            <Select aria-label={`Answer for ${item.label}`} required value={answer} onChange={(e) => setAnswer(e.target.value)} className="w-64">
              <option value="">Choose your answer</option>
              {item.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          ) : (
            <Input aria-label={`Answer for ${item.label}`} required value={answer} onChange={(e) => setAnswer(e.target.value)} className="w-64" placeholder="Your answer" />
          )}
          {general ? (
            <Select aria-label="Where this answer applies" value={scope} onChange={(e) => setScope(e.target.value as "exact" | "general")} className="w-56">
              <option value="general">Use for all similar questions</option>
              <option value="exact">Only this exact question</option>
            </Select>
          ) : null}
          <Button type="submit" size="md" disabled={pending || !answer}>
            {pending ? "Saving…" : "Approve answer"}
          </Button>
          <ActionMessage result={result} />
        </form>
      )}
    </li>
  );
}

function FormEditor({ app, resumes, canGenerate, onClose }: { app: ApplicationView; resumes: ResumeRow[]; canGenerate: boolean; onClose: () => void }) {
  const router = useRouter();
  const run = app.latestRun;
  const [coverLetter, setCoverLetter] = useState(app.cover_letter ?? "");
  const [resumeId, setResumeId] = useState(app.resume_id ?? "");
  const [generating, setGenerating] = useState(false);
  const [genMessage, setGenMessage] = useState<{ error?: string; warnings?: string[] } | null>(null);
  const save = useAction();
  const editable = ["needs_review", "ready_to_apply", "failed", "needs_attention"].includes(app.status);
  const missing = (run?.missing_fields as Missing[] | undefined) ?? [];
  const mapping = (run?.field_mapping as Mapped[] | undefined) ?? [];
  const readiness = readinessOf(run);

  async function generate() {
    setGenerating(true);
    setGenMessage(null);
    try {
      const res = await fetch(`/api/applications/${app.id}/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "cover_letter" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not generate the cover letter.");
      setCoverLetter(data.coverLetter);
      setGenMessage({ warnings: data.warnings ?? [] });
      router.refresh();
    } catch (err) {
      setGenMessage({ error: err instanceof Error ? err.message : "Could not generate the cover letter." });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="text-sm">
        <p className="text-muted">
          {app.job.company} · {locationLabel(app.job)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={app.status} />
          <Badge tone={readiness.tone}>{readiness.label}</Badge>
          <Badge tone={app.job.form_support === "supported" ? "success" : app.job.form_support === "unsupported" ? "danger" : "neutral"}>
            {app.job.ats_provider ?? "Unknown system"}: {app.job.form_support === "supported" ? "supported" : app.job.form_support === "unsupported" ? "not supported" : "unverified"}
          </Badge>
        </div>
        {app.job.application_url ? (
          <a href={app.job.application_url} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 inline-block break-all text-sm underline underline-offset-4">
            Open the application form
          </a>
        ) : null}
      </div>

      {app.attention_reason ? <Notice tone={app.status === "failed" ? "danger" : "warning"}>{app.attention_reason}</Notice> : null}
      {app.status === "submission_unconfirmed" ? (
        <Notice tone="warning" title="Was this submitted?">
          Submit was pressed but the site did not confirm. Check your email or the employer&apos;s site, then record what happened in Applied Jobs. It will not be retried automatically.
        </Notice>
      ) : null}
      {app.job.status !== "open" ? <Notice tone="danger">This listing is marked {app.job.status}.</Notice> : null}

      {run?.blockers.length ? (
        <Notice tone="warning" title={`Last form run (${formatDateTime(run.started_at)})`}>
          <ul className="mt-1 list-disc pl-5">
            {run.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {run?.validation_errors.length ? (
        <Notice tone="danger" title="The form rejected the submission">
          {run.validation_errors.join(" ")}
        </Notice>
      ) : null}

      {missing.length > 0 ? (
        <div>
          <h3 className="text-xs font-semibold text-muted">Questions that need your answer</h3>
          <p className="mt-0.5 mb-2 text-xs text-faint">The agent never answers these itself. Approve an answer, then check the form again.</p>
          <ul className="space-y-2">
            {missing.map((m) => (
              <AnswerQuestion key={m.questionKey + m.label} item={m} />
            ))}
          </ul>
        </div>
      ) : null}

      <Field label="Resume to upload" htmlFor="fres">
        <Select
          id="fres"
          value={resumeId}
          disabled={!editable}
          onChange={(e) => {
            setResumeId(e.target.value);
            save.run(() => saveApplicationDetails(app.id, { resumeId: e.target.value || null }));
          }}
        >
          <option value="">Choose a resume</option>
          {resumes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.original_filename}
              {r.is_default ? " (default)" : ""}
            </option>
          ))}
        </Select>
      </Field>

      <div>
        <Field label="Cover letter (used only if the form asks for one)" htmlFor="fcl">
          <Textarea id="fcl" rows={10} value={coverLetter} disabled={!editable} onChange={(e) => setCoverLetter(e.target.value)} />
        </Field>
        {editable ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button disabled={save.pending} onClick={() => save.run(() => saveApplicationDetails(app.id, { coverLetter }))}>
              Save cover letter
            </Button>
            <Button disabled={generating || !canGenerate} title={!canGenerate ? "No AI provider is configured on the server" : undefined} onClick={generate}>
              {generating ? "Writing…" : coverLetter ? "Regenerate with AI" : "Generate with AI"}
            </Button>
            <ActionMessage result={save.result} />
          </div>
        ) : null}
        {genMessage?.error ? <div className="mt-2"><Notice tone="danger">{genMessage.error}</Notice></div> : null}
        {genMessage?.warnings?.length ? (
          <div className="mt-2">
            <Notice tone="warning" title="Check this draft against your resume">{genMessage.warnings.join(" ")}</Notice>
          </div>
        ) : null}
      </div>

      {mapping.length > 0 ? (
        <div>
          <h3 className="text-xs font-semibold text-muted">Form fields found on the last run</h3>
          <table className="mt-1.5 w-full text-sm">
            <thead className="text-left text-xs text-faint">
              <tr>
                <th className="py-1 pr-3 font-normal">Field</th>
                <th className="py-1 pr-3 font-normal">Will be filled with</th>
                <th className="py-1 font-normal">Source</th>
              </tr>
            </thead>
            <tbody>
              {mapping.map((m, i) => (
                <tr key={i} className="border-t border-border align-top">
                  <td className="py-1.5 pr-3">
                    {m.label || m.kind}
                    {m.required ? <span className="text-danger" title="Required"> *</span> : null}
                  </td>
                  <td className={cx("py-1.5 pr-3 break-words", m.status !== "filled" && "text-muted")}>
                    {m.status === "filled" ? (m.value ?? "Attached") : m.status === "skipped" ? "Left blank (optional)" : (m.reason ?? "Needs your answer")}
                  </td>
                  <td className="py-1.5 text-xs text-muted">{m.source ? m.source.replace("_", " ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">Run &quot;Check form&quot; to see which fields this form asks for and how each would be answered. Checking never submits anything.</p>
      )}

      {editable ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <ActionButton action={() => createBatch("form_preflight", [app.id])}>Check form</ActionButton>
          {app.status !== "ready_to_apply" ? (
            <ActionButton variant="primary" action={() => markReady([app.id])} onDone={(r) => r.ok && onClose()}>
              Mark ready
            </ActionButton>
          ) : (
            <ActionButton variant="ghost" action={() => returnToReview(app.id)}>
              Back to review
            </ActionButton>
          )}
          {app.status === "needs_attention" ? (
            <ActionButton
              variant="ghost"
              action={() => resolveUnconfirmed(app.id, "confirmed")}
              confirm="Record this as submitted because you completed the application yourself?"
              onDone={(r) => r.ok && onClose()}
            >
              I applied manually
            </ActionButton>
          ) : null}
          <ActionButton variant="ghost" action={() => setApplicationStatus(app.id, "withdrawn")} confirm="Withdraw this application and move it to Trash? It will not be submitted." onDone={(r) => r.ok && onClose()}>
            Move to Trash
          </ActionButton>
        </div>
      ) : null}
    </div>
  );
}

export function FormQueue({ applications, resumes, canGenerate }: { applications: ApplicationView[]; resumes: ResumeRow[]; canGenerate: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>(() => (applications.some((a) => a.status === "needs_review") ? "review" : applications.some((a) => a.status === "ready_to_apply") ? "ready" : "review"));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const bulk = useAction();

  const current = TABS.find((t) => t.id === tab)!;
  const rows = applications.filter((a) => (current.statuses as readonly string[]).includes(a.status));
  const open = applications.find((a) => a.id === openId) ?? null;
  const chosen = rows.filter((a) => selected.has(a.id)).map((a) => a.id);
  const selectable = tab === "review" || tab === "ready";

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2" role="tablist" aria-label="Application status">
        {TABS.map((t) => {
          const count = applications.filter((a) => (t.statuses as readonly string[]).includes(a.status)).length;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setSelected(new Set());
                bulk.clear();
              }}
              className={cx("rounded-md px-2.5 py-1 text-sm", tab === t.id ? "bg-surface-2 font-medium" : "text-muted hover:text-text")}
            >
              {t.label} <span className="tabular-nums text-faint">{count}</span>
            </button>
          );
        })}
      </div>

      {rows.length > 0 && selectable ? (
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
          <Button size="sm" disabled={chosen.length === 0 || bulk.pending} onClick={() => bulk.run(() => createBatch("form_preflight", chosen))}>
            Check {chosen.length || ""} form{chosen.length === 1 ? "" : "s"}
          </Button>
          {tab === "review" ? (
            <Button size="sm" variant="primary" disabled={chosen.length === 0 || bulk.pending} onClick={() => bulk.run(() => markReady(chosen), (r) => r.ok && setSelected(new Set()))}>
              Mark ready
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={chosen.length === 0 || bulk.pending} onClick={() => bulk.run(() => createBatch("form", chosen), (r) => r.ok && setSelected(new Set()))}>
              Create batch for review ({chosen.length})
            </Button>
          )}
          <ActionMessage result={bulk.result} />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="p-4">
          <EmptyState title={applications.length === 0 ? "No form applications yet" : `Nothing ${current.label.toLowerCase()}`}>
            {applications.length === 0 ? "Prepare applications from the eligible jobs above, or add form-method jobs from Job Search." : undefined}
          </EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((app) => {
            const readiness = readinessOf(app.latestRun);
            return (
              <li key={app.id} className="flex items-start gap-3 px-4 py-3">
                {selectable ? (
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
                    <Badge tone={readiness.tone}>{readiness.label}</Badge>
                    <Badge tone={app.job.form_support === "supported" ? "success" : app.job.form_support === "unsupported" ? "danger" : "neutral"}>
                      {app.job.ats_provider ?? "unknown system"}
                    </Badge>
                    {app.resume_id ? null : <Badge tone="warning">No resume selected</Badge>}
                  </span>
                  {app.attention_reason ? <span className="mt-1 block text-xs text-warning">{app.attention_reason}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.job.title ?? "Application"} wide>
        {open ? <FormEditor key={`${open.id}:${open.latestRun?.id}:${open.updated_at}`} app={open} resumes={resumes} canGenerate={canGenerate} onClose={() => setOpenId(null)} /> : null}
      </Drawer>
    </Card>
  );
}
