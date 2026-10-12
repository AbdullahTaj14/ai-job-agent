import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApplicationRow, BatchItemRow, EmailRow, PreferencesRow, ProfileRow, ResumeRow } from "@/lib/db/types";
import { GmailClient } from "@/lib/email/gmail";
import { GmailAuthError, getGmailAccess } from "@/lib/email/oauth";
import { processEmailItem, reconcileEmail, type EmailSendContext, type EmailSendStore, type GmailGateway, type Outcome } from "@/lib/email/sender";
import { log } from "@/lib/log";

export async function recordOutcome(db: SupabaseClient, itemId: string, outcome: Outcome): Promise<void> {
  const { error } = await db.rpc("worker_record_outcome", {
    p_item_id: itemId,
    p_item_status: outcome.itemStatus,
    p_application_status: outcome.applicationStatus ?? null,
    p_email_status: outcome.emailStatus ?? null,
    p_error: outcome.error ?? null,
    p_retry_at: outcome.retryAt?.toISOString() ?? null,
    p_gmail_message_id: outcome.gmailMessageId ?? null,
    p_gmail_thread_id: outcome.gmailThreadId ?? null,
    p_confirmation_status: outcome.confirmationStatus ?? null,
    p_confirmation_evidence: outcome.evidence ?? null,
    p_attention_reason: outcome.error ?? null,
  });
  if (error) throw new Error(`worker_record_outcome: ${error.message}`);
}

function store(db: SupabaseClient, email: EmailRow): EmailSendStore {
  return {
    async markSending(emailId, messageId) {
      const { error } = await db
        .from("application_emails")
        .update({
          send_status: "sending",
          attempt_count: email.attempt_count + 1,
          last_attempt_at: new Date().toISOString(),
          rfc822_message_id: messageId,
        })
        .eq("id", emailId);
      // If the attempt cannot be recorded, do not send: an unrecorded send could not be reconciled.
      if (error) throw new Error(`Could not record the send attempt: ${error.message}`);
    },
    recordOutcome: (itemId, outcome) => recordOutcome(db, itemId, outcome),
    async downloadAttachment(storagePath) {
      const { data, error } = await db.storage.from("resumes").download(storagePath);
      if (error || !data) throw new Error("Resume download failed");
      return Buffer.from(await data.arrayBuffer());
    },
  };
}

type Loaded = { ctx: EmailSendContext; email: EmailRow; userId: string };

async function loadContext(db: SupabaseClient, item: BatchItemRow, senderAddress: string): Promise<Loaded | null> {
  const [{ data: email }, { data: app }, { data: prefs }, { data: profile }] = await Promise.all([
    db.from("application_emails").select("*").eq("application_id", item.application_id).maybeSingle(),
    db.from("application_records").select("*").eq("id", item.application_id).maybeSingle(),
    db.from("job_preferences").select("max_retry_attempts").eq("user_id", item.user_id).maybeSingle(),
    db.from("candidate_profiles").select("full_name").eq("user_id", item.user_id).maybeSingle(),
  ]);
  if (!email || !app) return null;
  const emailRow = email as EmailRow;

  let attachment: EmailSendContext["attachment"] = null;
  if (emailRow.attachment_resume_id) {
    const { data: resume } = await db
      .from("resumes")
      .select("storage_path, original_filename, mime_type")
      .eq("id", emailRow.attachment_resume_id)
      .eq("user_id", item.user_id)
      .maybeSingle();
    const r = resume as Pick<ResumeRow, "storage_path" | "original_filename" | "mime_type"> | null;
    if (r) attachment = { filename: r.original_filename, mimeType: r.mime_type, storagePath: r.storage_path };
  }

  return {
    email: emailRow,
    userId: item.user_id,
    ctx: {
      itemId: item.id,
      attemptCount: item.attempt_count,
      maxAttempts: (prefs as Pick<PreferencesRow, "max_retry_attempts"> | null)?.max_retry_attempts ?? 3,
      applicationStatus: (app as ApplicationRow).status,
      sender: { name: (profile as Pick<ProfileRow, "full_name"> | null)?.full_name ?? null, address: senderAddress },
      attachment,
      email: {
        id: emailRow.id,
        recipient: emailRow.recipient,
        subject: emailRow.subject,
        body: emailRow.body,
        idempotencyKey: emailRow.idempotency_key,
        sendStatus: emailRow.send_status,
        gmailMessageId: emailRow.gmail_message_id,
        gmailThreadId: emailRow.gmail_thread_id,
        lastAttemptAt: emailRow.last_attempt_at,
      },
    },
  };
}

async function gateway(db: SupabaseClient, userId: string): Promise<{ gmail: GmailGateway; account: string }> {
  const access = await getGmailAccess(db, userId);
  const client = new GmailClient({ getAccessToken: access.getAccessToken });
  return {
    account: access.connection.account ?? "",
    gmail: {
      canReconcile: access.connection.canReconcile,
      send: (raw) => client.send(raw),
      findSent: (key, messageId, attemptedAt) => client.findSent(key, messageId, attemptedAt),
    },
  };
}

/** Handles one claimed email item end to end. Never throws for an expected failure. */
export async function handleEmailItem(db: SupabaseClient, item: BatchItemRow): Promise<void> {
  let gmail: GmailGateway;
  let account: string;
  try {
    ({ gmail, account } = await gateway(db, item.user_id));
  } catch (err) {
    const authProblem = err instanceof GmailAuthError;
    // Nothing was sent. Without Gmail there is no point retrying until the user reconnects.
    await recordOutcome(db, item.id, {
      itemStatus: authProblem ? "needs_attention" : "pending",
      applicationStatus: authProblem ? "needs_attention" : "queued",
      emailStatus: authProblem ? "failed" : undefined,
      error: authProblem ? `${(err as Error).message} Nothing was sent.` : "Gmail could not be reached; will retry.",
      retryAt: authProblem ? undefined : new Date(Date.now() + 5 * 60_000),
    });
    return;
  }

  const loaded = await loadContext(db, item, account);
  if (!loaded) {
    await recordOutcome(db, item.id, { itemStatus: "failed", applicationStatus: "failed", error: "The email draft for this application is missing." });
    return;
  }
  const outcome = await processEmailItem(loaded.ctx, { store: store(db, loaded.email), gmail });
  log.info("email.item_processed", { item: item.id, status: outcome.itemStatus, application_status: outcome.applicationStatus });
}

/**
 * A worker that died after claiming an item but before recording the send
 * attempt cannot have sent anything, so the item simply goes back in the queue.
 * (Items that did reach "sending" are settled by reconcilePendingEmails.)
 */
export async function recoverStaleEmailItems(db: SupabaseClient, staleAfterMs: number): Promise<void> {
  const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
  const { data } = await db
    .from("automation_batch_items")
    .select("*, automation_batches!inner(batch_type)")
    .eq("status", "processing")
    .eq("automation_batches.batch_type", "email")
    .lt("locked_at", cutoff)
    .limit(25);
  for (const item of (data as BatchItemRow[] | null) ?? []) {
    const { data: email } = await db.from("application_emails").select("send_status").eq("application_id", item.application_id).maybeSingle();
    if ((email as Pick<EmailRow, "send_status"> | null)?.send_status !== "queued") continue;
    try {
      await recordOutcome(db, item.id, {
        itemStatus: "pending",
        applicationStatus: "queued",
        emailStatus: "queued",
        error: "The worker stopped before sending; this will be tried again.",
      });
    } catch (err) {
      log.error("email.stale_recovery_failed", { item: item.id, error: err as Error });
    }
  }
}

/**
 * Looks at every send whose result is unknown (including ones a crashed worker
 * left mid-flight) and settles it against Gmail. This is the only path by
 * which an uncertain message can later be declared sent or not sent.
 */
export async function reconcilePendingEmails(db: SupabaseClient, staleAfterMs: number): Promise<void> {
  const staleBefore = new Date(Date.now() - staleAfterMs).toISOString();
  const { data, error } = await db
    .from("application_emails")
    .select("*")
    .in("send_status", ["sending", "uncertain"])
    .lt("last_attempt_at", new Date(Date.now() - 90_000).toISOString())
    .limit(25);
  if (error || !data?.length) return;

  for (const email of data as EmailRow[]) {
    try {
      const { data: items } = await db
        .from("automation_batch_items")
        .select("*")
        .eq("application_id", email.application_id)
        .order("created_at", { ascending: false })
        .limit(1);
      const item = (items as BatchItemRow[] | null)?.[0];
      if (!item) continue;
      // Still genuinely in flight in another loop: leave it alone until it is stale.
      if (item.status === "processing" && item.locked_at && item.locked_at > staleBefore) continue;

      let gmail: GmailGateway;
      let account: string;
      try {
        ({ gmail, account } = await gateway(db, email.user_id));
      } catch {
        gmail = { canReconcile: false, send: async () => ({ kind: "auth", message: "Gmail is not connected." }), findSent: async () => ({ status: "unavailable", reason: "Gmail is not connected." }) };
        account = "";
      }
      const loaded = await loadContext(db, item, account);
      if (!loaded) continue;
      const outcome = await reconcileEmail(loaded.ctx, { store: store(db, loaded.email), gmail });
      // Avoid rewriting an unchanged "still unknown" state on every pass.
      const unchanged = outcome.emailStatus === "uncertain" && email.send_status === "uncertain" && item.status === "needs_attention";
      if (!unchanged) await recordOutcome(db, item.id, outcome);
    } catch (err) {
      log.error("email.reconcile_failed", { email: email.id, error: err as Error });
    }
  }
}
