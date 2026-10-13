"use client";

import { restoreApplication } from "@/lib/actions/applications";
import type { ApplicationView } from "@/lib/data";
import { ActionButton } from "./client";
import { locationLabel } from "./job-list";
import { Badge, Card, EmptyState, formatDate } from "./ui";

/** Mirrors the database rule: once something reached the employer, "withdrawn" is final. */
const wasSent = (app: ApplicationView) => Boolean(app.submitted_at) || app.confirmation_status !== "none" || Boolean(app.email?.gmail_message_id);

export function TrashList({ applications }: { applications: ApplicationView[] }) {
  if (applications.length === 0) {
    return (
      <Card className="p-4">
        <EmptyState title="Trash is empty">Applications you withdraw from Email Applications, Form Applications or Applied Jobs appear here.</EmptyState>
      </Card>
    );
  }

  return (
    <Card>
      <p className="border-b border-border px-4 py-2.5 text-sm text-muted">
        {applications.length} withdrawn application{applications.length === 1 ? "" : "s"}
      </p>
      <ul className="divide-y divide-border">
        {applications.map((app) => {
          const sent = wasSent(app);
          const posting = app.job.application_url ?? app.job.source_url;
          return (
            <li key={app.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{app.job.title}</p>
                <p className="truncate text-sm text-muted">
                  {app.job.company} · {locationLabel(app.job)}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-faint">
                  <Badge>{app.method === "email" ? "Email" : "Form"}</Badge>
                  <Badge tone={sent ? "info" : "neutral"}>{sent ? "Withdrawn after it was sent" : "Never sent"}</Badge>
                  <span>· withdrawn {formatDate(app.updated_at)}</span>
                  <span className="capitalize">· {app.job.source.replace("_", " ")}</span>
                  {posting ? (
                    <a href={posting} target="_blank" rel="noopener noreferrer" className="underline hover:text-text">
                      Open posting
                    </a>
                  ) : null}
                </p>
              </div>
              {sent ? (
                <span className="text-xs text-faint">Cannot be restored</span>
              ) : (
                <ActionButton size="sm" action={() => restoreApplication(app.id)}>
                  Restore
                </ActionButton>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
