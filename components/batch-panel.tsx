"use client";

import { approveBatch, cancelBatch, excludeBatchItem, retryBatchItem, startBatch } from "@/lib/actions/applications";
import type { BatchView } from "@/lib/data";
import type { BatchItemRow } from "@/lib/db/types";
import { ActionButton, AutoRefresh } from "./client";
import { Badge, Card, formatDateTime } from "./ui";

const ITEM: Record<BatchItemRow["status"], { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  pending: { label: "Pending", tone: "neutral" },
  processing: { label: "In progress", tone: "info" },
  succeeded: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  skipped: { label: "Skipped", tone: "neutral" },
  needs_attention: { label: "Needs attention", tone: "warning" },
  cancelled: { label: "Removed", tone: "neutral" },
};

const BATCH: Record<BatchView["status"], { label: string; tone: "neutral" | "info" | "success" | "warning" }> = {
  draft: { label: "Awaiting your approval", tone: "warning" },
  approved: { label: "Approved, not started", tone: "info" },
  running: { label: "Running", tone: "info" },
  completed: { label: "Finished", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export type BatchLabels = { title: string; done: string; start: string; startConfirm: string };

/**
 * One batch: what is in it, what has actually happened to each item, and the
 * two separate steps (approve, then start) before anything is dispatched.
 * Counts are tallied from the items' stored statuses.
 */
export function BatchPanel({
  batch,
  names,
  labels,
  paused,
  blockedReason,
}: {
  batch: BatchView;
  names: Record<string, string>;
  labels: BatchLabels;
  paused: boolean;
  /** Why the batch cannot be started right now (e.g. Gmail not connected). */
  blockedReason?: string;
}) {
  const c = (status: BatchItemRow["status"]) => batch.counts[status] ?? 0;
  const total = batch.items.length;
  const active = batch.status === "running" && c("pending") + c("processing") > 0;
  const isPreflight = batch.batch_type === "form_preflight";
  const summary: [string, number][] = [
    ["Total selected", total],
    [batch.status === "running" || batch.status === "completed" ? "Pending" : "Ready", c("pending")],
    ["In progress", c("processing")],
    [labels.done, c("succeeded")],
    ["Failed", c("failed")],
    ["Needs attention", c("needs_attention")],
    ["Skipped", c("skipped") + c("cancelled")],
  ];

  return (
    <Card>
      <AutoRefresh active={active} intervalMs={4000} />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{labels.title}</h3>
          <Badge tone={BATCH[batch.status].tone}>{BATCH[batch.status].label}</Badge>
          {active && paused ? <Badge tone="warning">Automation paused</Badge> : null}
          <span className="text-xs text-faint">Created {formatDateTime(batch.created_at)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {batch.status === "draft" && !isPreflight ? (
            <ActionButton variant="primary" action={() => approveBatch(batch.id)} disabled={c("pending") === 0} title={c("pending") === 0 ? "Nothing in this batch is ready" : undefined}>
              Approve batch ({c("pending")})
            </ActionButton>
          ) : null}
          {batch.status === "approved" ? (
            <ActionButton variant="primary" action={() => startBatch(batch.id)} confirm={labels.startConfirm.replace("{n}", String(c("pending")))} disabled={Boolean(blockedReason)} title={blockedReason}>
              {labels.start} ({c("pending")})
            </ActionButton>
          ) : null}
          {batch.status === "draft" || batch.status === "approved" || active ? (
            <ActionButton variant="ghost" action={() => cancelBatch(batch.id)} confirm="Cancel this batch? Items that have not started go back to Ready. Anything in progress will finish and record its result.">
              Cancel batch
            </ActionButton>
          ) : null}
        </div>
      </div>
      {batch.status === "approved" && blockedReason ? <p className="border-t border-border px-4 py-2 text-xs text-warning">{blockedReason}</p> : null}
      {batch.status === "draft" && !isPreflight ? (
        <p className="border-t border-border px-4 py-2 text-xs text-muted">
          Review the list below. Approving does not send anything; you start the batch as a separate step.
        </p>
      ) : null}

      <dl className="grid grid-cols-3 gap-px border-t border-border bg-border sm:grid-cols-7">
        {summary.map(([label, value]) => (
          <div key={label} className="bg-surface px-3 py-2">
            <dt className="text-[11px] text-muted">{label}</dt>
            <dd className="text-base font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <ul className="max-h-80 divide-y divide-border overflow-y-auto border-t border-border">
        {batch.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{names[item.application_id] ?? "Application"}</span>
            <span className="flex items-center gap-2">
              {item.attempt_count > 1 ? <span className="text-xs text-faint">attempt {item.attempt_count}</span> : null}
              {item.status === "pending" && item.next_attempt_at ? <span className="text-xs text-faint">retry after {formatDateTime(item.next_attempt_at)}</span> : null}
              <Badge tone={ITEM[item.status].tone}>{ITEM[item.status].label}</Badge>
              {item.status === "pending" && batch.status !== "completed" ? (
                <ActionButton size="sm" variant="ghost" showMessage={false} action={() => excludeBatchItem(item.id)}>
                  Remove
                </ActionButton>
              ) : null}
              {item.status === "failed" && !isPreflight ? (
                <ActionButton size="sm" variant="ghost" action={() => retryBatchItem(item.id)} confirm="Retry this item? Only do this if you are sure the first attempt did not go through.">
                  Retry
                </ActionButton>
              ) : null}
            </span>
            {item.last_error ? <p className="w-full text-xs text-muted">{item.last_error}</p> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
