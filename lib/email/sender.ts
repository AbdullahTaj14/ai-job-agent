import type { ReconcileResult, SendResult } from "./gmail";
import { InvalidEmailError, buildMimeMessage, messageIdFor } from "./mime";

/**
 * The send state machine for one application email. It depends only on the
 * two small interfaces below, so the same code runs against Gmail and
 * Supabase in production and against in-memory fakes in tests.
 *
 * The rule it exists to enforce: a message is sent at most once. Before any
 * network call the attempt is recorded; if the result is ever unknown, the
 * next step is to look in Gmail, never to send again.
 */

export type EmailSendContext = {
  itemId: string;
  attemptCount: number;
  maxAttempts: number;
  email: {
    id: string;
    recipient: string;
    subject: string;
    body: string;
    idempotencyKey: string;
    sendStatus: "draft" | "queued" | "sending" | "sent" | "failed" | "uncertain" | "skipped";
    gmailMessageId: string | null;
    gmailThreadId: string | null;
    lastAttemptAt: string | null;
  };
  applicationStatus: string;
  sender: { name: string | null; address: string };
  attachment: { filename: string; mimeType: string; storagePath: string } | null;
};

export type Outcome = {
  itemStatus: "pending" | "succeeded" | "failed" | "needs_attention";
  applicationStatus?: "email_sent" | "queued" | "failed" | "needs_attention" | "submission_unconfirmed";
  emailStatus?: "queued" | "sent" | "failed" | "uncertain";
  error?: string;
  retryAt?: Date;
  gmailMessageId?: string;
  gmailThreadId?: string;
  confirmationStatus?: "provider_confirmed" | "unconfirmed";
  evidence?: Record<string, unknown>;
};

export interface EmailSendStore {
  /** Persisted before the network call, so a crash mid-send leaves a trace. */
  markSending(emailId: string, messageId: string): Promise<void>;
  recordOutcome(itemId: string, outcome: Outcome): Promise<void>;
  downloadAttachment(storagePath: string): Promise<Buffer>;
}

export interface GmailGateway {
  /** False when the user has not granted permission to read sent-mail headers. */
  readonly canReconcile: boolean;
  send(raw: Buffer): Promise<SendResult>;
  findSent(idempotencyKey: string, messageId: string, attemptedAt: Date): Promise<ReconcileResult>;
}

export type SenderDeps = {
  store: EmailSendStore;
  gmail: GmailGateway;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

/** A message that left Gmail can take a moment to appear in Sent. */
const RECONCILE_GRACE_MS = 3 * 60_000;

export function retryDelayMs(attempt: number): number {
  return Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, attempt - 1));
}

const UNVERIFIABLE =
  "The send result is unknown and could not be checked automatically. Look in your Gmail Sent folder, then mark this as sent or not sent.";

async function recordWithRetry(deps: SenderDeps, itemId: string, outcome: Outcome): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      await deps.store.recordOutcome(itemId, outcome);
      return;
    } catch (err) {
      lastError = err;
      await sleep(500 * 2 ** i);
    }
  }
  // The email row still says "sending", so the next pass reconciles against Gmail instead of resending.
  throw lastError;
}

/** Works out what happened to an attempt whose result we never learned. */
export async function reconcileEmail(ctx: EmailSendContext, deps: SenderDeps): Promise<Outcome> {
  const now = (deps.now ?? (() => new Date()))();
  const stillUncertain = (reason: string): Outcome => ({
    itemStatus: "needs_attention",
    applicationStatus: "submission_unconfirmed",
    emailStatus: "uncertain",
    confirmationStatus: "unconfirmed",
    error: reason,
  });

  if (ctx.email.gmailMessageId) {
    return {
      itemStatus: "succeeded",
      applicationStatus: "email_sent",
      emailStatus: "sent",
      gmailMessageId: ctx.email.gmailMessageId,
      gmailThreadId: ctx.email.gmailThreadId ?? ctx.email.gmailMessageId,
      confirmationStatus: "provider_confirmed",
    };
  }
  if (!deps.gmail.canReconcile) return stillUncertain(UNVERIFIABLE);

  const attemptedAt = ctx.email.lastAttemptAt ? new Date(ctx.email.lastAttemptAt) : now;
  const found = await deps.gmail.findSent(ctx.email.idempotencyKey, messageIdFor(ctx.email.idempotencyKey), attemptedAt);

  if (found.status === "found") {
    return {
      itemStatus: "succeeded",
      applicationStatus: "email_sent",
      emailStatus: "sent",
      gmailMessageId: found.id,
      gmailThreadId: found.threadId,
      confirmationStatus: "provider_confirmed",
      evidence: { reconciled_from_gmail: true, gmail_message_id: found.id },
    };
  }
  if (found.status === "unavailable") return stillUncertain(`${found.reason} ${UNVERIFIABLE}`);

  if (now.getTime() - attemptedAt.getTime() < RECONCILE_GRACE_MS) {
    return stillUncertain("Waiting to confirm with Gmail whether this message was sent.");
  }
  // Gmail's Sent label, scanned back past the attempt, does not contain it: it was not sent.
  return {
    itemStatus: "failed",
    applicationStatus: "failed",
    emailStatus: "failed",
    error: "Gmail has no record of this message, so it was not sent. It is safe to retry.",
  };
}

export async function processEmailItem(ctx: EmailSendContext, deps: SenderDeps): Promise<Outcome> {
  const finish = async (outcome: Outcome) => {
    await recordWithRetry(deps, ctx.itemId, outcome);
    return outcome;
  };

  // Already confirmed, or an earlier attempt is unresolved: never send from here.
  if (ctx.email.gmailMessageId || ctx.email.sendStatus === "sending" || ctx.email.sendStatus === "uncertain") {
    return finish(await reconcileEmail(ctx, deps));
  }
  if (ctx.email.sendStatus !== "queued") {
    return finish({
      itemStatus: "needs_attention",
      applicationStatus: "needs_attention",
      error: `The email was in an unexpected state (${ctx.email.sendStatus}) and was not sent.`,
    });
  }
  if (!ctx.attachment) {
    return finish({ itemStatus: "failed", applicationStatus: "failed", emailStatus: "failed", error: "No resume is attached to this email." });
  }

  let raw: Buffer;
  let messageId: string;
  try {
    const content = await deps.store.downloadAttachment(ctx.attachment.storagePath);
    ({ raw, messageId } = buildMimeMessage({
      from: ctx.sender,
      to: ctx.email.recipient,
      subject: ctx.email.subject,
      body: ctx.email.body,
      idempotencyKey: ctx.email.idempotencyKey,
      attachment: { filename: ctx.attachment.filename, mimeType: ctx.attachment.mimeType, content },
    }));
  } catch (err) {
    // Nothing has been sent yet, so this is a clean, definitive failure.
    return finish({
      itemStatus: "failed",
      applicationStatus: "failed",
      emailStatus: "failed",
      error: err instanceof InvalidEmailError ? err.message : "The resume attachment could not be loaded.",
    });
  }

  await deps.store.markSending(ctx.email.id, messageId);
  const result = await deps.gmail.send(raw);

  switch (result.kind) {
    case "sent":
      return finish({
        itemStatus: "succeeded",
        applicationStatus: "email_sent",
        emailStatus: "sent",
        gmailMessageId: result.id,
        gmailThreadId: result.threadId,
        confirmationStatus: "provider_confirmed",
        evidence: { gmail_message_id: result.id, gmail_thread_id: result.threadId },
      });
    case "auth":
      return finish({ itemStatus: "needs_attention", applicationStatus: "needs_attention", emailStatus: "failed", error: `${result.message} Reconnect Gmail, then retry.` });
    case "invalid":
      return finish({ itemStatus: "failed", applicationStatus: "failed", emailStatus: "failed", error: result.message });
    case "daily_quota":
      // Rejected outright, so re-queueing cannot duplicate anything. Try again much later.
      return finish({
        itemStatus: "pending",
        applicationStatus: "queued",
        emailStatus: "queued",
        error: result.message,
        retryAt: new Date((deps.now ?? (() => new Date()))().getTime() + 6 * 3600_000),
      });
    case "rate_limited": {
      if (ctx.attemptCount >= ctx.maxAttempts) {
        return finish({ itemStatus: "failed", applicationStatus: "failed", emailStatus: "failed", error: `${result.message} Gave up after ${ctx.attemptCount} attempts.` });
      }
      const delay = Math.max(retryDelayMs(ctx.attemptCount), (result.retryAfterSeconds ?? 0) * 1000);
      return finish({
        itemStatus: "pending",
        applicationStatus: "queued",
        emailStatus: "queued",
        error: result.message,
        retryAt: new Date((deps.now ?? (() => new Date()))().getTime() + delay),
      });
    }
    case "uncertain":
      return finish({
        itemStatus: "needs_attention",
        applicationStatus: "submission_unconfirmed",
        emailStatus: "uncertain",
        confirmationStatus: "unconfirmed",
        error: `${result.message} Checking Gmail before doing anything else.`,
      });
  }
}
