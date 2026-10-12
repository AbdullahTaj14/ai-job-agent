"use client";

import { useState } from "react";
import { STATUS_LABELS } from "@/lib/applications/state";
import { createApplications, setJobFeedback, setJobFlag, type CreateResult } from "@/lib/actions/applications";
import type { JobFeedRow, MatchFactor } from "@/lib/db/types";
import { countryName } from "@/lib/locations/data";
import { ActionButton, Drawer } from "./client";
import { Badge, Button, Notice, ScoreBadge, StatusBadge, cx, formatDate } from "./ui";

const METHOD: Record<JobFeedRow["application_method"], { label: string; tone: "info" | "success" | "neutral" }> = {
  email: { label: "Email", tone: "success" },
  form: { label: "Form", tone: "info" },
  external: { label: "Employer site", tone: "neutral" },
  unknown: { label: "Method not stated", tone: "neutral" },
};

const FACTOR_LABELS: Record<string, string> = {
  skills: "Skills",
  title: "Role and title",
  experience: "Experience",
  location: "Location",
  keywords: "Keywords",
  workMode: "Work mode",
  employmentType: "Job type",
};

export function locationLabel(job: Pick<JobFeedRow, "city" | "country" | "location_text" | "work_mode">): string {
  const place = [job.city, job.country ? countryName(job.country) : null].filter(Boolean).join(", ") || job.location_text || "Location not stated";
  return job.work_mode && job.work_mode !== "onsite" ? `${place} · ${job.work_mode}` : place;
}

function salaryLabel(job: JobFeedRow): string | null {
  if (!job.salary_min && !job.salary_max) return null;
  const fmt = (n: number) => new Intl.NumberFormat("en").format(n);
  const range = job.salary_min && job.salary_max ? `${fmt(job.salary_min)} – ${fmt(job.salary_max)}` : fmt((job.salary_min ?? job.salary_max)!);
  return `${job.salary_currency ?? ""} ${range}${job.salary_period ? ` / ${job.salary_period}` : ""}`.trim();
}

function Bullets({ title, items, tone }: { title: string; items: string[]; tone?: "warning" | "danger" }) {
  if (!items?.length) return null;
  return (
    <div>
      <h3 className={cx("text-xs font-semibold", tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-muted")}>{title}</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function ApplyResult({ result, onReapply }: { result: CreateResult | null; onReapply: (jobIds: string[]) => void }) {
  if (!result) return null;
  const already = result.problems.filter((p) => p.code === "already_applied");
  return (
    <div className="space-y-2" aria-live="polite">
      {result.created > 0 ? <Notice tone="success">{result.created} added to your application queue.</Notice> : null}
      {result.problems.length > 0 ? (
        <Notice tone="warning" title={`${result.problems.length} not added`}>
          <ul className="mt-1 list-disc pl-5">
            {[...new Set(result.problems.map((p) => p.message))].map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          {already.length > 0 ? (
            <Button
              size="sm"
              className="mt-2"
              onClick={() => {
                if (window.confirm(`You have already applied to ${already.length === 1 ? "this job" : `${already.length} of these jobs`}. Start a second application anyway?`)) {
                  onReapply(already.map((p) => p.jobId));
                }
              }}
            >
              Apply again anyway
            </Button>
          ) : null}
        </Notice>
      ) : null}
    </div>
  );
}

function JobDetails({ job, onApply, applyResult, applying }: { job: JobFeedRow; onApply: (jobIds: string[], method: "email" | "form", reapply?: boolean) => void; applyResult: CreateResult | null; applying: boolean }) {
  const factors = Object.entries(job.factors ?? {}).filter((entry): entry is [string, MatchFactor] => typeof entry[1] === "object" && entry[1] !== null);
  const adjustment = typeof job.factors?.feedbackAdjustment === "number" ? job.factors.feedbackAdjustment : 0;
  const salary = salaryLabel(job);
  const method = job.application_method === "email" || job.application_method === "form" ? job.application_method : null;

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-muted">
          {job.company} · {locationLabel(job)}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <ScoreBadge score={job.score} hasGaps={job.missing?.length > 0} />
          <Badge tone={METHOD[job.application_method].tone}>{METHOD[job.application_method].label}</Badge>
          {job.employment_type ? <Badge>{job.employment_type.replace("_", " ")}</Badge> : null}
          {job.experience_level ? <Badge>{job.experience_level}</Badge> : null}
          {job.job_status !== "open" ? <Badge tone="danger">Listing {job.job_status}</Badge> : null}
          {job.application_status ? <StatusBadge status={job.application_status} /> : null}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Posted</dt>
          <dd>{job.posted_at ? formatDate(job.posted_at) : "Unknown (the source does not say)"}</dd>
          <dt className="text-muted">Found</dt>
          <dd>{formatDate(job.first_seen_at)}</dd>
          <dt className="text-muted">Source</dt>
          <dd className="capitalize">{job.source.replace("_", " ")}</dd>
          {salary ? (
            <>
              <dt className="text-muted">Salary</dt>
              <dd>{salary}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <div className="flex flex-wrap gap-2">
        {job.application_id ? (
          <a href={job.application_method_used === "email" ? "/email-applications" : "/form-applications"} className="text-sm underline underline-offset-4">
            Already in your queue ({STATUS_LABELS[job.application_status!]})
          </a>
        ) : (
          <>
            {method === "form" ? (
              <Button variant="primary" disabled={applying} onClick={() => onApply([job.job_id], "form")}>
                {applying ? "Adding…" : "Add to Form Applications"}
              </Button>
            ) : null}
            <Button variant={method === "email" ? "primary" : "secondary"} disabled={applying} onClick={() => onApply([job.job_id], "email")}>
              {applying ? "Adding…" : "Add to Email Applications"}
            </Button>
          </>
        )}
        {job.application_url ? (
          <a href={job.application_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-9 items-center rounded-md border border-border-strong px-3.5 text-sm font-medium">
            Open application page
          </a>
        ) : null}
        {job.source_url && job.source_url !== job.application_url ? (
          <a href={job.source_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-9 items-center px-2 text-sm text-muted underline underline-offset-4">
            Original listing
          </a>
        ) : null}
      </div>
      <ApplyResult result={applyResult} onReapply={(ids) => onApply(ids, method ?? "email", true)} />

      {job.application_method === "external" ? (
        <Notice tone="info">
          This posting links out to the employer or an aggregator and publishes no application address. Apply through the link and mark it &quot;Applied elsewhere&quot;, or, if you
          know an address that accepts applications for it, add it to Email Applications and enter the address there.
        </Notice>
      ) : null}
      {job.form_support === "unsupported" ? <Notice tone="warning">This application system needs an account or blocks automation. Apply manually using the link.</Notice> : null}

      {job.contact_email ? (
        <div className="rounded-md border border-border p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{job.contact_email}</span>
            <Badge tone={job.contact_email_status === "listed_in_posting" ? "success" : "warning"}>
              {job.contact_email_status === "listed_in_posting" ? "Published as the application address" : "Unverified: found in the posting, purpose unclear"}
            </Badge>
          </p>
          {job.contact_email_evidence ? <p className="mt-1 text-xs text-muted">From the posting: &quot;{job.contact_email_evidence}&quot;</p> : null}
        </div>
      ) : null}

      <div className="space-y-3">
        {job.explanation ? <p className="text-sm">{job.explanation}</p> : null}
        <Bullets title="Why it matches" items={job.matching} />
        <Bullets title="Stated requirements you may not meet" items={job.missing} tone="danger" />
        <Bullets title="Check before applying" items={job.concerns} tone="warning" />
        {job.missing?.length ? <p className="text-xs text-faint">A high score does not mean every mandatory requirement is met.</p> : null}
      </div>

      {factors.length ? (
        <div>
          <h3 className="text-xs font-semibold text-muted">How the score was calculated {job.llm_score !== null ? `(rule-based ${job.deterministic_score}, AI review ${job.llm_score})` : "(rule-based)"}</h3>
          <table className="mt-1.5 w-full text-sm">
            <tbody>
              {factors.map(([key, f]) => (
                <tr key={key} className="border-t border-border">
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal">{FACTOR_LABELS[key] ?? key}</th>
                  <td className="py-1.5 pr-3 tabular-nums">{f.score}</td>
                  <td className="py-1.5 pr-3 text-xs text-faint tabular-nums">×{f.weight}</td>
                  <td className="py-1.5 text-xs text-muted">{f.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {adjustment !== 0 ? <p className="mt-1 text-xs text-faint">Adjusted {adjustment > 0 ? "+" : ""}{adjustment} from your relevance feedback.</p> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5 border-t border-border pt-4">
        <ActionButton size="sm" showMessage={false} action={() => setJobFlag(job.match_id, "saved", !job.saved)}>{job.saved ? "Unsave" : "Save"}</ActionButton>
        <ActionButton size="sm" showMessage={false} action={() => setJobFeedback(job.match_id, job.feedback === "relevant" ? null : "relevant")}>
          {job.feedback === "relevant" ? "Marked relevant ✓" : "Relevant"}
        </ActionButton>
        <ActionButton size="sm" showMessage={false} action={() => setJobFeedback(job.match_id, job.feedback === "not_relevant" ? null : "not_relevant")}>
          {job.feedback === "not_relevant" ? "Marked not relevant ✓" : "Not relevant"}
        </ActionButton>
        <ActionButton size="sm" showMessage={false} action={() => setJobFlag(job.match_id, "applied_elsewhere", !job.applied_elsewhere)}>
          {job.applied_elsewhere ? "Undo applied elsewhere" : "Applied elsewhere"}
        </ActionButton>
        <ActionButton size="sm" showMessage={false} action={() => setJobFlag(job.match_id, "excluded", !job.excluded)}>{job.excluded ? "Restore" : "Exclude"}</ActionButton>
      </div>

      {job.description_text ? (
        <div>
          <h3 className="text-xs font-semibold text-muted">Job description</h3>
          {/* Rendered as plain text: posting content is never interpreted as markup. */}
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">{job.description_text}</p>
        </div>
      ) : (
        <p className="text-sm text-muted">The source did not provide a description.</p>
      )}
    </div>
  );
}

export function JobList({ jobs }: { jobs: JobFeedRow[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<CreateResult | null>(null);
  const open = jobs.find((j) => j.job_id === openId) ?? null;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const chosen = jobs.filter((j) => selected.has(j.job_id));
  // Any job can be applied to by email if the user supplies an address; only form-method jobs have a form.
  const eligible = (method: "email" | "form") => chosen.filter((j) => !j.application_id && (method === "email" || j.application_method === "form"));
  const needAddress = eligible("email").filter((j) => !j.contact_email).length;

  async function apply(jobIds: string[], method: "email" | "form", reapply = false) {
    setApplying(true);
    try {
      setApplyResult(await createApplications(jobIds, method, reapply));
      setSelected(new Set());
    } catch {
      setApplyResult({ ok: false, created: 0, problems: [{ jobId: "", code: "error", message: "The request did not complete." }] });
    } finally {
      setApplying(false);
    }
  }

  return (
    <>
      <div className="mb-2 flex min-h-9 flex-wrap items-center gap-2 text-sm">
        <label className="inline-flex items-center gap-1.5 text-muted">
          <input
            type="checkbox"
            aria-label="Select all jobs on this page"
            checked={jobs.length > 0 && selected.size === jobs.length}
            onChange={(e) => setSelected(e.target.checked ? new Set(jobs.map((j) => j.job_id)) : new Set())}
            className="size-4 accent-[var(--accent)]"
          />
          {selected.size ? `${selected.size} selected` : "Select all"}
        </label>
        {selected.size > 0 ? (
          <>
            <Button size="sm" variant="primary" disabled={applying || eligible("email").length === 0} onClick={() => apply(eligible("email").map((j) => j.job_id), "email")}>
              Add {eligible("email").length} to Email Applications
            </Button>
            <Button size="sm" variant="primary" disabled={applying || eligible("form").length === 0} onClick={() => apply(eligible("form").map((j) => j.job_id), "form")}>
              Add {eligible("form").length} to Form Applications
            </Button>
            {needAddress > 0 ? (
              <span className="text-xs text-muted">
                {needAddress} of the selected {needAddress === 1 ? "job publishes" : "jobs publish"} no application address. You will be asked to enter one before it can be sent.
              </span>
            ) : null}
          </>
        ) : null}
      </div>
      {!open ? (
        <div className="mb-3">
          <ApplyResult result={applyResult} onReapply={() => {}} />
        </div>
      ) : null}

      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {jobs.map((job) => (
          <li key={job.job_id} className="flex items-start gap-3 px-3 py-3">
            <input type="checkbox" aria-label={`Select ${job.title} at ${job.company}`} checked={selected.has(job.job_id)} onChange={() => toggle(job.job_id)} className="mt-1.5 size-4 accent-[var(--accent)]" />
            <ScoreBadge score={job.score} hasGaps={job.missing?.length > 0} />
            <button type="button" onClick={() => { setApplyResult(null); setOpenId(job.job_id); }} className="min-w-0 flex-1 rounded text-left">
              <span className="block truncate text-sm font-medium">{job.title}</span>
              <span className="block truncate text-sm text-muted">
                {job.company} · {locationLabel(job)}
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge tone={METHOD[job.application_method].tone}>{METHOD[job.application_method].label}</Badge>
                <span className="text-xs text-faint">{job.posted_at ? `Posted ${formatDate(job.posted_at)}` : "Posting date unknown"}</span>
                <span className="text-xs text-faint capitalize">· {job.source.replace("_", " ")}</span>
                {job.saved ? <Badge tone="info">Saved</Badge> : null}
                {job.application_status ? <StatusBadge status={job.application_status} /> : null}
                {job.applied_elsewhere ? <Badge>Applied elsewhere</Badge> : null}
                {job.missing?.length ? <Badge tone="warning">{job.missing.length} possible gap{job.missing.length === 1 ? "" : "s"}</Badge> : null}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.title ?? "Job"} wide>
        {open ? <JobDetails job={open} onApply={apply} applyResult={applyResult} applying={applying} /> : null}
      </Drawer>
    </>
  );
}
