import type { FormRunResult } from "./runner";

export type FormOutcome = {
  itemStatus: "pending" | "succeeded" | "failed" | "needs_attention";
  /** Undefined means "leave the application's status alone" (preflight). */
  applicationStatus?: "submitted" | "submission_unconfirmed" | "needs_attention" | "failed" | "queued";
  confirmationStatus?: "page_confirmed" | "unconfirmed";
  error?: string;
  retryAt?: Date;
};

const describeMissing = (result: FormRunResult) =>
  result.missing.length
    ? ` Unanswered: ${result.missing
        .slice(0, 5)
        .map((m) => `"${m.label}"`)
        .join(", ")}${result.missing.length > 5 ? ` and ${result.missing.length - 5} more` : ""}.`
    : "";

/**
 * Translates what happened in the browser into queue and application state.
 * The asymmetry is deliberate: "submitted" requires the site's own
 * confirmation, and once submit has been pressed nothing is retried automatically.
 */
export function formOutcome(
  result: FormRunResult,
  mode: "preflight" | "submit",
  attempt: { count: number; max: number; now?: Date },
): FormOutcome {
  const reason = result.blockers.join(" ") || undefined;

  if (mode === "preflight") {
    if (result.status === "preflight_ready" || result.status === "preflight_blocked") return { itemStatus: "succeeded" };
    return { itemStatus: result.status === "failed" ? "failed" : "needs_attention", error: reason };
  }

  switch (result.status) {
    case "submitted":
      return { itemStatus: "succeeded", applicationStatus: "submitted", confirmationStatus: "page_confirmed" };
    case "unconfirmed":
      return {
        itemStatus: "needs_attention",
        applicationStatus: "submission_unconfirmed",
        confirmationStatus: "unconfirmed",
        error: `${reason ?? "The result could not be confirmed."} Check with the employer's site or your email for a confirmation, then mark this as submitted or not submitted. It will not be retried automatically.`,
      };
    case "needs_attention":
      return { itemStatus: "needs_attention", applicationStatus: "needs_attention", error: `${reason ?? "This form needs your attention."}${describeMissing(result)}` };
    case "failed": {
      // A browser hiccup before submit is safe to try again; a form that rejected the answers is not.
      const transient = !result.submitClicked && result.validationErrors.length === 0;
      if (transient && attempt.count < attempt.max) {
        const delay = Math.min(30 * 60_000, 2 * 60_000 * 2 ** Math.max(0, attempt.count - 1));
        return { itemStatus: "pending", applicationStatus: "queued", error: reason, retryAt: new Date((attempt.now ?? new Date()).getTime() + delay) };
      }
      const errors = result.validationErrors.length ? ` ${result.validationErrors.slice(0, 3).join(" ")}` : "";
      return { itemStatus: "failed", applicationStatus: "failed", error: `${reason ?? "The form could not be completed."}${errors}` };
    }
    default:
      return { itemStatus: "needs_attention", applicationStatus: "needs_attention", error: "Unexpected result from the form run." };
  }
}

/** What to do with a run whose worker died, based on how far it had got. */
export function staleFormOutcome(run: { run_status: string; phase: string } | null, mode: "preflight" | "submit"): FormOutcome {
  if (mode === "preflight") return { itemStatus: "pending" };
  if (run?.run_status === "submitted") {
    return { itemStatus: "succeeded", applicationStatus: "submitted", confirmationStatus: "page_confirmed" };
  }
  if (run && (run.phase === "submit_clicked" || run.phase === "verifying")) {
    return {
      itemStatus: "needs_attention",
      applicationStatus: "submission_unconfirmed",
      confirmationStatus: "unconfirmed",
      error: "The worker stopped right after pressing submit, so the result is unknown. Check for a confirmation, then mark this as submitted or not submitted.",
    };
  }
  // Never reached the submit button: nothing was sent, so it can safely go back in the queue.
  return { itemStatus: "pending", applicationStatus: "queued", error: "The worker stopped before submitting; this will be tried again." };
}
