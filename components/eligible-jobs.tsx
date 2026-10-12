"use client";

import { useState } from "react";
import { createApplications, type CreateResult } from "@/lib/actions/applications";
import type { JobFeedRow } from "@/lib/db/types";
import { locationLabel } from "./job-list";
import { Badge, Button, Card, Notice, ScoreBadge, formatDate } from "./ui";

/** Jobs of one application method that have no application yet, with a bulk "prepare" action. */
export function EligibleJobs({ jobs, method }: { jobs: JobFeedRow[]; method: "email" | "form" }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CreateResult | null>(null);
  if (jobs.length === 0) return null;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function prepare() {
    setBusy(true);
    try {
      setResult(await createApplications([...selected], method));
      setSelected(new Set());
    } catch {
      setResult({ ok: false, created: 0, problems: [{ jobId: "", code: "error", message: "The request did not complete." }] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">
            Eligible jobs <span className="font-normal text-faint">({jobs.length})</span>
          </h2>
          <p className="text-xs text-muted">
            {method === "email"
              ? "Postings that publish an address to apply to. Nothing is drafted or sent until you prepare and approve it."
              : "Postings with an online application form. Nothing is filled in or submitted until you approve it."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setSelected(selected.size === jobs.length ? new Set() : new Set(jobs.map((j) => j.job_id)))}>
            {selected.size === jobs.length ? "Clear" : "Select all"}
          </Button>
          <Button variant="primary" disabled={busy || selected.size === 0} onClick={prepare}>
            {busy ? "Preparing…" : `Prepare ${selected.size || ""} application${selected.size === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
      {result ? (
        <div className="space-y-2 border-t border-border px-4 py-3" aria-live="polite">
          {result.created > 0 ? <Notice tone="success">{result.created} application{result.created === 1 ? "" : "s"} prepared below.</Notice> : null}
          {result.problems.length > 0 ? <Notice tone="warning">{[...new Set(result.problems.map((p) => p.message))].join(" ")}</Notice> : null}
        </div>
      ) : null}
      <ul className="max-h-96 divide-y divide-border overflow-y-auto border-t border-border">
        {jobs.map((job) => (
          <li key={job.job_id}>
            <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5">
              <input type="checkbox" checked={selected.has(job.job_id)} onChange={() => toggle(job.job_id)} className="mt-1.5 size-4 accent-[var(--accent)]" />
              <ScoreBadge score={job.score} hasGaps={job.missing?.length > 0} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{job.title}</span>
                <span className="block truncate text-sm text-muted">
                  {job.company} · {locationLabel(job)}
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-faint">
                  <span>{job.posted_at ? `Posted ${formatDate(job.posted_at)}` : "Posting date unknown"}</span>
                  <span className="capitalize">· {job.source.replace("_", " ")}</span>
                  {method === "email" && job.contact_email ? (
                    <>
                      <span>· {job.contact_email}</span>
                      <Badge tone={job.contact_email_status === "listed_in_posting" ? "success" : "warning"}>
                        {job.contact_email_status === "listed_in_posting" ? "Published address" : "Unverified"}
                      </Badge>
                    </>
                  ) : null}
                  {method === "form" ? (
                    <Badge tone={job.form_support === "supported" ? "success" : job.form_support === "unsupported" ? "danger" : "neutral"}>
                      {job.ats_provider ? `${job.ats_provider}: ` : ""}
                      {job.form_support === "supported" ? "supported" : job.form_support === "unsupported" ? "not supported" : "unverified form"}
                    </Badge>
                  ) : null}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Card>
  );
}
