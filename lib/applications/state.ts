/**
 * Application state machine. The database enforces the same transitions with
 * a trigger (supabase/migrations/0001_schema.sql); tests assert both agree.
 */
export const APPLICATION_STATUSES = [
  "discovered",
  "saved",
  "needs_review",
  "ready_to_apply",
  "queued",
  "sending",
  "submitting",
  "email_sent",
  "submitted",
  "submission_unconfirmed",
  "failed",
  "needs_attention",
  "withdrawn",
  "rejected",
  "interview",
  "offer",
  "hired",
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export type ApplicationMethod = "email" | "form";

export const TRANSITIONS: Record<ApplicationStatus, readonly ApplicationStatus[]> = {
  discovered: ["saved", "needs_review"],
  saved: ["needs_review"],
  needs_review: ["ready_to_apply", "needs_attention", "withdrawn"],
  ready_to_apply: ["needs_review", "queued", "withdrawn"],
  queued: ["sending", "submitting", "ready_to_apply", "needs_attention", "failed"],
  sending: ["email_sent", "failed", "needs_attention", "submission_unconfirmed", "queued"],
  submitting: ["submitted", "failed", "needs_attention", "submission_unconfirmed", "queued"],
  failed: ["queued", "needs_review", "ready_to_apply", "withdrawn"],
  needs_attention: [
    "needs_review",
    "ready_to_apply",
    "queued",
    "failed",
    "withdrawn",
    "email_sent",
    "submitted",
  ],
  submission_unconfirmed: ["email_sent", "submitted", "failed", "needs_attention"],
  email_sent: ["interview", "rejected", "offer", "withdrawn"],
  submitted: ["interview", "rejected", "offer", "withdrawn"],
  interview: ["offer", "rejected", "withdrawn", "hired"],
  offer: ["hired", "rejected", "withdrawn"],
  // Only before anything was sent; the database checks that (restore_application).
  withdrawn: ["needs_review"],
  rejected: [],
  hired: [],
};

export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Confirmed as applied: these leave the active queues and live in Applied Jobs. Withdrawn ones live in Trash. */
export const APPLIED_STATUSES: readonly ApplicationStatus[] = [
  "email_sent",
  "submitted",
  "interview",
  "offer",
  "hired",
  "rejected",
];

/** Work the agent is doing right now; never re-queued automatically. */
export const IN_FLIGHT_STATUSES: readonly ApplicationStatus[] = ["queued", "sending", "submitting"];

/** Still open for editing and approval. */
export const ACTIVE_STATUSES: readonly ApplicationStatus[] = [
  "needs_review",
  "ready_to_apply",
  "failed",
  "needs_attention",
];

export const MANUAL_STATUSES: readonly ApplicationStatus[] = [
  "withdrawn",
  "rejected",
  "interview",
  "offer",
  "hired",
];

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  discovered: "Discovered",
  saved: "Saved",
  needs_review: "Needs review",
  ready_to_apply: "Ready to apply",
  queued: "Queued",
  sending: "Sending",
  submitting: "Submitting",
  email_sent: "Email sent",
  submitted: "Submitted",
  submission_unconfirmed: "Submission unconfirmed",
  failed: "Failed",
  needs_attention: "Needs attention",
  withdrawn: "Withdrawn",
  rejected: "Rejected",
  interview: "Interview",
  offer: "Offer",
  hired: "Hired",
};

export type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

export function statusTone(status: ApplicationStatus): StatusTone {
  switch (status) {
    case "email_sent":
    case "submitted":
    case "interview":
    case "offer":
    case "hired":
      return "success";
    case "queued":
    case "sending":
    case "submitting":
    case "ready_to_apply":
      return "info";
    case "submission_unconfirmed":
    case "needs_attention":
    case "needs_review":
      return "warning";
    case "failed":
    case "rejected":
      return "danger";
    default:
      return "neutral";
  }
}
