import type { Metadata } from "next";
import { SentFolder } from "@/components/sent-folder";
import { Badge, Card, EmptyState, PageHeader, formatDateTime } from "@/components/ui";
import { getGmailConnection, requireOnboarded } from "@/lib/data";
import type { EmailRow } from "@/lib/db/types";
import { GMAIL_SCOPES, gmailWebLink } from "@/lib/email/gmail";

export const metadata: Metadata = { title: "Email History" };

const STATUS: Record<EmailRow["send_status"], { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  draft: { label: "Draft", tone: "neutral" },
  queued: { label: "Queued", tone: "info" },
  sending: { label: "Sending", tone: "info" },
  sent: { label: "Sent", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  uncertain: { label: "Unconfirmed", tone: "warning" },
  skipped: { label: "Skipped", tone: "neutral" },
};

export default async function EmailHistoryPage() {
  const ctx = await requireOnboarded();
  const [{ data: emailData }, gmail] = await Promise.all([
    ctx.supabase.from("application_emails").select("*").order("updated_at", { ascending: false }).limit(300),
    getGmailConnection(ctx),
  ]);
  const emails = (emailData as EmailRow[] | null) ?? [];

  // Resolve each email's job through its application.
  const appIds = emails.map((e) => e.application_id);
  const { data: apps } = appIds.length
    ? await ctx.supabase.from("application_records").select("id, job_id").in("id", appIds)
    : { data: [] as { id: string; job_id: string }[] };
  const jobIds = [...new Set((apps ?? []).map((a) => a.job_id))];
  const { data: jobs } = jobIds.length
    ? await ctx.supabase.from("jobs").select("id, title, company").in("id", jobIds)
    : { data: [] as { id: string; title: string; company: string }[] };
  const jobByApp = new Map(
    (apps ?? []).map((a) => [a.id, (jobs ?? []).find((j) => j.id === a.job_id) ?? null] as const),
  );

  const sent = emails.filter((e) => e.send_status === "sent").length;
  const account = gmail?.account_identity ?? null;

  return (
    <>
      <PageHeader
        title="Email History"
        description="Every application email this agent drafted or sent. Only messages this agent sent are listed; the rest of your mailbox is not shown here."
        actions={<Badge tone="success">{sent} sent</Badge>}
      />
      <div className="space-y-5">
        {emails.length === 0 ? (
          <EmptyState title="No emails yet">Emails appear here once you prepare an email application.</EmptyState>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-border text-left text-xs text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Job</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Recipient and subject</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Date</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Gmail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {emails.map((email) => {
                  const job = jobByApp.get(email.application_id);
                  const link = gmailWebLink(account, email.gmail_thread_id);
                  return (
                    <tr key={email.id} className="align-top">
                      <td className="max-w-56 px-4 py-2.5">
                        <span className="block truncate font-medium">{job?.title ?? "Job removed"}</span>
                        <span className="block truncate text-xs text-muted">{job?.company ?? ""}</span>
                      </td>
                      <td className="max-w-72 px-4 py-2.5">
                        <span className="block truncate">{email.recipient || "No recipient"}</span>
                        <span className="block truncate text-xs text-muted">{email.subject || "No subject"}</span>
                        {email.last_error && email.send_status !== "sent" ? <span className="mt-0.5 block text-xs text-danger">{email.last_error}</span> : null}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted tabular-nums">
                        {email.sent_at ? formatDateTime(email.sent_at, ctx.prefs.timezone) : email.last_attempt_at ? `Tried ${formatDateTime(email.last_attempt_at, ctx.prefs.timezone)}` : "—"}
                        {email.attempt_count > 1 ? <span className="block">{email.attempt_count} attempts</span> : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={STATUS[email.send_status].tone}>{STATUS[email.send_status].label}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {email.gmail_message_id ? (
                          <>
                            <span className="block font-mono text-faint">{email.gmail_message_id}</span>
                            {link ? (
                              <a href={link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                                Open in Gmail
                              </a>
                            ) : null}
                          </>
                        ) : (
                          <span className="text-faint">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
        <SentFolder available={Boolean(gmail?.status === "connected" && gmail.scopes.includes(GMAIL_SCOPES.metadata))} />
      </div>
    </>
  );
}
