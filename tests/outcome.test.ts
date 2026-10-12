import { describe, expect, it } from "vitest";
import { canTransition } from "@/lib/applications/state";
import { formOutcome, staleFormOutcome } from "@/lib/forms/outcome";
import type { FormRunResult } from "@/lib/forms/runner";
import { describeDbError } from "@/lib/http";

const result = (o: Partial<FormRunResult>): FormRunResult => ({
  status: "failed",
  submitClicked: false,
  mapping: [],
  missing: [],
  blockers: [],
  validationErrors: [],
  evidence: {},
  listingClosed: false,
  steps: 1,
  ...o,
});
const attempt = { count: 1, max: 3, now: new Date("2026-10-11T12:00:00Z") };

describe("form run outcomes", () => {
  it("records a submission only when the site confirmed it", () => {
    expect(formOutcome(result({ status: "submitted", submitClicked: true }), "submit", attempt)).toEqual({
      itemStatus: "succeeded",
      applicationStatus: "submitted",
      confirmationStatus: "page_confirmed",
    });
  });

  it("marks a clicked-but-unacknowledged submit as unconfirmed and never retries it", () => {
    const outcome = formOutcome(result({ status: "unconfirmed", submitClicked: true, blockers: ["Submit was pressed but the site showed no confirmation."] }), "submit", attempt);
    expect(outcome).toMatchObject({ itemStatus: "needs_attention", applicationStatus: "submission_unconfirmed", confirmationStatus: "unconfirmed" });
    expect(outcome.retryAt).toBeUndefined();
    expect(outcome.error).toMatch(/will not be retried automatically/);
  });

  it("sends blocked forms to needs attention with the unanswered questions named", () => {
    const outcome = formOutcome(
      result({
        status: "needs_attention",
        blockers: ["1 required question has no verified answer. Nothing was submitted."],
        missing: [{ label: "Salary expectations", kind: "salary", questionKey: "salary expectations", reason: "x", sensitive: true }],
      }),
      "submit",
      attempt,
    );
    expect(outcome).toMatchObject({ itemStatus: "needs_attention", applicationStatus: "needs_attention" });
    expect(outcome.error).toContain('"Salary expectations"');
  });

  it("retries a browser failure before submit, with backoff, up to the limit", () => {
    const transient = result({ status: "failed", blockers: ["The browser could not complete the form (timeout). Nothing was submitted."] });
    const first = formOutcome(transient, "submit", attempt);
    expect(first).toMatchObject({ itemStatus: "pending", applicationStatus: "queued" });
    expect(first.retryAt!.getTime() - attempt.now.getTime()).toBe(120_000);
    expect(formOutcome(transient, "submit", { ...attempt, count: 3 })).toMatchObject({ itemStatus: "failed", applicationStatus: "failed" });
  });

  it("does not retry a form that rejected the answers", () => {
    const outcome = formOutcome(result({ status: "failed", validationErrors: ["Email is invalid."] }), "submit", attempt);
    expect(outcome).toMatchObject({ itemStatus: "failed", applicationStatus: "failed" });
    expect(outcome.error).toContain("Email is invalid.");
  });

  it("leaves the application untouched after a preflight check", () => {
    expect(formOutcome(result({ status: "preflight_ready" }), "preflight", attempt)).toEqual({ itemStatus: "succeeded" });
    expect(formOutcome(result({ status: "preflight_blocked" }), "preflight", attempt)).toEqual({ itemStatus: "succeeded" });
    expect(formOutcome(result({ status: "needs_attention", blockers: ["CAPTCHA"] }), "preflight", attempt).applicationStatus).toBeUndefined();
  });

  it("only ever produces status changes the state machine allows from 'submitting'", () => {
    const outcomes = [
      formOutcome(result({ status: "submitted" }), "submit", attempt),
      formOutcome(result({ status: "unconfirmed", submitClicked: true }), "submit", attempt),
      formOutcome(result({ status: "needs_attention" }), "submit", attempt),
      formOutcome(result({ status: "failed" }), "submit", attempt),
      formOutcome(result({ status: "failed", validationErrors: ["x"] }), "submit", attempt),
    ];
    for (const o of outcomes) expect(canTransition("submitting", o.applicationStatus!), o.applicationStatus).toBe(true);
  });
});

describe("recovery after a worker crash", () => {
  it("re-queues a run that never reached the submit button", () => {
    expect(staleFormOutcome({ run_status: "running", phase: "filling" }, "submit")).toMatchObject({ itemStatus: "pending", applicationStatus: "queued" });
    expect(staleFormOutcome(null, "submit")).toMatchObject({ itemStatus: "pending", applicationStatus: "queued" });
  });

  it("treats a crash after the click as unknown, not as a failure to retry", () => {
    for (const phase of ["submit_clicked", "verifying"]) {
      expect(staleFormOutcome({ run_status: "running", phase }, "submit")).toMatchObject({
        itemStatus: "needs_attention",
        applicationStatus: "submission_unconfirmed",
        confirmationStatus: "unconfirmed",
      });
    }
  });

  it("finalises a run that had already recorded its confirmation", () => {
    expect(staleFormOutcome({ run_status: "submitted", phase: "done" }, "submit")).toMatchObject({ itemStatus: "succeeded", applicationStatus: "submitted" });
  });
});

describe("database error messages", () => {
  it("explains coded errors without leaking internals", () => {
    expect(describeDbError("ALREADY_APPLIED")).toMatch(/already applied/);
    expect(describeDbError("PRIOR_ATTEMPT_UNRESOLVED")).toMatch(/still in progress or unconfirmed/);
    expect(describeDbError("NOT_READY: recipient is unverified and was not acknowledged")).toBe("Recipient is unverified and was not acknowledged.");
    expect(describeDbError('relation "secret_table" does not exist')).toBe("The request could not be completed.");
  });
});
