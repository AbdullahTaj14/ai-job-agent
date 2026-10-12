import { requireUserApi } from "@/lib/auth/dal";
import type { EmailRow } from "@/lib/db/types";
import { GmailClient } from "@/lib/email/gmail";
import { GmailAuthError, getGmailAccess } from "@/lib/email/oauth";
import { HttpError, api, enforceRateLimit } from "@/lib/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * Optional read-only look at the connected account's Sent folder (headers
 * only). Each message is labelled by whether this agent sent it, so personal
 * mail is never presented as a job application.
 */
export const GET = api(async () => {
  const user = await requireUserApi();
  await enforceRateLimit("gmail_sent", 30, 3600);

  let access;
  try {
    access = await getGmailAccess(createAdminClient(), user.id);
  } catch (err) {
    if (err instanceof GmailAuthError) throw new HttpError(409, err.message, "gmail_not_connected");
    throw err;
  }
  if (!access.connection.canReconcile) {
    throw new HttpError(403, "Viewing Sent mail needs the optional sent-mail permission. Reconnect Gmail with it enabled.", "scope_missing");
  }

  const gmail = new GmailClient({ getAccessToken: access.getAccessToken });
  const result = await gmail.listSent(20);
  if (!result.ok) throw new HttpError(502, "Gmail did not return the Sent folder.");

  const supabase = await createClient();
  const ids = result.messages.map((m) => m.id);
  const { data } = ids.length
    ? await supabase.from("application_emails").select("gmail_message_id, application_id").in("gmail_message_id", ids)
    : { data: [] };
  const ours = new Map(((data as Pick<EmailRow, "gmail_message_id" | "application_id">[] | null) ?? []).map((e) => [e.gmail_message_id, e.application_id]));

  return Response.json({
    account: access.connection.account,
    messages: result.messages.map((m) => ({
      id: m.id,
      threadId: m.threadId,
      to: m.to,
      subject: m.subject,
      date: m.date,
      sentByAgent: ours.has(m.id),
      applicationId: ours.get(m.id) ?? null,
    })),
  });
});
