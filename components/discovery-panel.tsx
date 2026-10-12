"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { startDiscovery } from "@/lib/actions/settings";
import type { DiscoveryRunRow } from "@/lib/db/types";
import { ActionMessage, useAction } from "./client";
import { Badge, Button, Card, formatDateTime } from "./ui";

const SOURCE_TONE = { ok: "success", skipped: "neutral", error: "danger", blocked: "warning", not_configured: "warning" } as const;
const SOURCE_LABEL = { ok: "Read", skipped: "Up to date", error: "Failed", blocked: "Access refused", not_configured: "Not configured" } as const;

/**
 * Starts a discovery run and shows what the worker has actually done so far.
 * Stage text and counts come straight from the run record; there is no
 * simulated progress.
 */
export function DiscoveryPanel({ initialRun, canRun, blockedReason }: { initialRun: DiscoveryRunRow | null; canRun: boolean; blockedReason?: string }) {
  const router = useRouter();
  const [run, setRun] = useState(initialRun);
  const [waitingLong, setWaitingLong] = useState(false);
  const { pending, result, run: runAction } = useAction();
  const active = run?.status === "queued" || run?.status === "running";

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch("/api/status?scope=discovery", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { run: DiscoveryRunRow | null };
        setRun(data.run);
        // Queued for a while with nothing picking it up usually means the worker is not running.
        setWaitingLong(data.run?.status === "queued" && Date.now() - new Date(data.run.created_at).getTime() > 30_000);
        if (data.run && data.run.status !== "queued" && data.run.status !== "running") router.refresh();
      } catch {
        // Keep the last known state; the next tick will try again.
      }
    };
    const id = setInterval(tick, 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [active, router]);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Job discovery</h2>
          <p className="mt-0.5 text-sm text-muted">
            {!run
              ? "No search has been run yet."
              : run.status === "queued"
                ? "Queued. Waiting for the worker to pick it up."
                : run.status === "running"
                  ? (run.stage ?? "Running")
                  : run.status === "completed"
                    ? `Last run ${formatDateTime(run.completed_at)}: ${run.jobs_seen} listings read, ${run.jobs_matched} new matches for you.`
                    : `Last run failed${run.error ? `: ${run.error}` : "."}`}
          </p>
          {waitingLong && run?.status === "queued" ? (
            <p className="mt-1 text-xs text-warning">
              Still queued. The background worker is not running. Stop the app and start it again with{" "}
              <code className="font-mono">npm run dev</code>, which runs the website and the worker together.
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <ActionMessage result={result} />
          <Button
            variant="primary"
            disabled={!canRun || active || pending}
            title={!canRun ? blockedReason : undefined}
            onClick={() =>
              runAction(startDiscovery, (r) => {
                if (r.ok) setRun((prev) => ({ ...(prev ?? ({} as DiscoveryRunRow)), status: "queued", stage: null, created_at: new Date().toISOString(), source_results: [] }));
              })
            }
          >
            {active ? "Searching…" : pending ? "Starting…" : run ? "Search again" : "Search for jobs"}
          </Button>
        </div>
      </div>
      {!canRun && blockedReason ? <p className="border-t border-border px-4 py-2.5 text-xs text-muted">{blockedReason}</p> : null}
      {run?.source_results?.length ? (
        <ul className="divide-y divide-border border-t border-border">
          {run.source_results.map((s) => (
            <li key={s.source_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
              <span className="min-w-0 truncate">{s.label}</span>
              <span className="flex items-center gap-3 text-xs text-muted">
                {s.status === "ok" || s.status === "skipped" ? (
                  <span className="tabular-nums">
                    {s.fetched} read · {s.kept} relevant · {s.new_jobs} new
                  </span>
                ) : (
                  <span className="max-w-xs truncate" title={s.error}>
                    {s.error}
                  </span>
                )}
                <Badge tone={SOURCE_TONE[s.status]}>{SOURCE_LABEL[s.status]}</Badge>
              </span>
              {s.notes?.length ? <p className="w-full text-xs text-faint">{s.notes.join(" ")}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
