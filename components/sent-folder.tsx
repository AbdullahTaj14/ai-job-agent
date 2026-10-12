"use client";

import { useState } from "react";
import { Badge, Button, Card, Notice } from "./ui";

type SentMessage = { id: string; threadId: string; to: string | null; subject: string | null; date: string | null; sentByAgent: boolean };

/**
 * Optional, read-only view of the connected account's Sent folder. Loaded only
 * when asked for, shows headers only, and marks which messages this agent sent
 * so personal mail is never mistaken for an application.
 */
export function SentFolder({ available }: { available: boolean }) {
  const [state, setState] = useState<{ loading: boolean; error?: string; account?: string; messages?: SentMessage[] }>({ loading: false });

  async function load() {
    setState({ loading: true });
    try {
      const res = await fetch("/api/gmail/sent", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load the Sent folder.");
      setState({ loading: false, account: data.account, messages: data.messages });
    } catch (err) {
      setState({ loading: false, error: err instanceof Error ? err.message : "Could not load the Sent folder." });
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Gmail Sent folder</h2>
          <p className="text-xs text-muted">
            {available
              ? "A live, read-only look at your most recent sent mail (addresses and subjects only). Nothing here is stored."
              : "Not available: this needs the optional sent-mail permission. Reconnect Gmail with verification enabled in Settings."}
          </p>
        </div>
        <Button disabled={!available || state.loading} onClick={load}>
          {state.loading ? "Loading…" : state.messages ? "Refresh" : "Show recent sent mail"}
        </Button>
      </div>
      {state.error ? (
        <div className="border-t border-border px-4 py-3">
          <Notice tone="danger">{state.error}</Notice>
        </div>
      ) : null}
      {state.messages ? (
        state.messages.length === 0 ? (
          <p className="border-t border-border px-4 py-3 text-sm text-muted">The Sent folder is empty.</p>
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {state.messages.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{m.subject ?? "(no subject)"}</span>
                  <span className="block truncate text-xs text-muted">
                    To {m.to ?? "unknown"} · {m.date ?? ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone={m.sentByAgent ? "success" : "neutral"}>{m.sentByAgent ? "Sent by this agent" : "Other mail"}</Badge>
                  <a
                    href={`https://mail.google.com/mail/u/${encodeURIComponent(state.account ?? "0")}/#sent/${encodeURIComponent(m.threadId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs underline underline-offset-4"
                  >
                    Open
                  </a>
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </Card>
  );
}
