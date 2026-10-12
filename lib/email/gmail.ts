import { IDEMPOTENCY_HEADER } from "./mime";

export const GMAIL_SCOPES = {
  /** Send mail as the user. The only scope sending needs. */
  send: "https://www.googleapis.com/auth/gmail.send",
  /**
   * Read message headers and labels, never bodies. Optional: enables checking
   * whether an uncertain send actually reached Sent, and the read-only Sent view.
   */
  metadata: "https://www.googleapis.com/auth/gmail.metadata",
} as const;
export const IDENTITY_SCOPES = ["openid", "email"];

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type SendResult =
  | { kind: "sent"; id: string; threadId: string }
  /** Gmail definitely did not accept the message. */
  | { kind: "auth"; message: string }
  | { kind: "rate_limited"; message: string; retryAfterSeconds: number | null }
  | { kind: "daily_quota"; message: string }
  | { kind: "invalid"; message: string }
  /** No definitive answer: the message may or may not have been sent. */
  | { kind: "uncertain"; message: string };

export type ReconcileResult =
  | { status: "found"; id: string; threadId: string }
  | { status: "not_found" }
  | { status: "unavailable"; reason: string };

export type SentMessageSummary = {
  id: string;
  threadId: string;
  to: string | null;
  subject: string | null;
  date: string | null;
  agentKey: string | null;
};

const API = "https://gmail.googleapis.com";

type GoogleErrorBody = { error?: { code?: number; message?: string; status?: string; errors?: { reason?: string }[] } };

function reasonOf(body: GoogleErrorBody): string {
  return body.error?.errors?.[0]?.reason ?? body.error?.status ?? "";
}

/** Maps a non-2xx Gmail response to what it means for "was the message sent?". */
export function classifySendFailure(status: number, body: GoogleErrorBody, retryAfter: string | null): SendResult {
  const reason = reasonOf(body);
  const message = body.error?.message ?? `Gmail returned ${status}`;
  const retryAfterSeconds = retryAfter && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) : null;

  if (status === 401) return { kind: "auth", message: "Gmail authorization has expired or was revoked." };
  if (status === 403 || status === 429) {
    if (/insufficient|PERMISSION_DENIED|forbidden|accessNotConfigured|domainPolicy/i.test(reason) && !/rate|quota|limit/i.test(reason + message)) {
      return { kind: "auth", message: `Gmail refused permission to send: ${message}` };
    }
    if (/daily|sending quota|dailyLimitExceeded|quotaExceeded/i.test(reason + " " + message)) {
      return { kind: "daily_quota", message: "Gmail's daily sending limit for this account has been reached." };
    }
    return { kind: "rate_limited", message: "Gmail is rate limiting this account.", retryAfterSeconds };
  }
  if (status === 400 || status === 404 || status === 413 || status === 422) {
    return { kind: "invalid", message: `Gmail rejected the message: ${message}` };
  }
  // 5xx and anything unrecognised: the request may have been processed.
  return { kind: "uncertain", message: `Gmail returned an unexpected ${status} response.` };
}

export type GmailClientOptions = {
  getAccessToken: () => Promise<string>;
  fetch?: FetchLike;
  timeoutMs?: number;
};

export class GmailClient {
  private fetchImpl: FetchLike;
  private timeoutMs: number;

  constructor(private options: GmailClientOptions) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await this.options.getAccessToken()}` };
  }

  /**
   * Sends one message. The outcome is deliberately explicit: only a 2xx
   * response with a message id counts as sent, and a network failure or
   * server error is reported as uncertain rather than as a failure.
   */
  async send(rawMime: Buffer): Promise<SendResult> {
    let headers: Record<string, string>;
    try {
      headers = await this.authHeaders();
    } catch (err) {
      return { kind: "auth", message: err instanceof Error ? err.message : "Gmail is not connected." };
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${API}/upload/gmail/v1/users/me/messages/send?uploadType=media`, {
        method: "POST",
        headers: { ...headers, "content-type": "message/rfc822" },
        body: new Uint8Array(rawMime),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: "uncertain", message: "The connection to Gmail failed before a response arrived." };
    }

    if (res.ok) {
      try {
        const data = (await res.json()) as { id?: string; threadId?: string };
        if (data.id) return { kind: "sent", id: data.id, threadId: data.threadId ?? data.id };
      } catch {
        // fall through
      }
      return { kind: "uncertain", message: "Gmail accepted the request but returned no message id." };
    }

    let body: GoogleErrorBody = {};
    try {
      body = (await res.json()) as GoogleErrorBody;
    } catch {
      // keep empty
    }
    return classifySendFailure(res.status, body, res.headers.get("retry-after"));
  }

  private async getJson<T>(path: string): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
    try {
      const res = await this.fetchImpl(`${API}${path}`, {
        headers: await this.authHeaders(),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, data: (await res.json()) as T };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  /** Recent messages in Sent with headers only. Needs the metadata scope. */
  async listSent(limit = 25, pageToken?: string): Promise<{ ok: true; messages: SentMessageSummary[]; internalDates: number[]; nextPageToken: string | null } | { ok: false; status: number }> {
    const params = new URLSearchParams({ labelIds: "SENT", maxResults: String(Math.min(limit, 50)) });
    if (pageToken) params.set("pageToken", pageToken);
    const listing = await this.getJson<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>(
      `/gmail/v1/users/me/messages?${params}`,
    );
    if (!listing.ok) return listing;

    const messages: SentMessageSummary[] = [];
    const internalDates: number[] = [];
    for (const ref of listing.data.messages ?? []) {
      const q = new URLSearchParams({ format: "metadata" });
      for (const h of ["To", "Subject", "Date", "Message-ID", IDEMPOTENCY_HEADER]) q.append("metadataHeaders", h);
      const detail = await this.getJson<{ id: string; threadId: string; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(
        `/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?${q}`,
      );
      if (!detail.ok) return detail;
      const header = (name: string) =>
        detail.data.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
      messages.push({
        id: detail.data.id,
        threadId: detail.data.threadId,
        to: header("To"),
        subject: header("Subject"),
        date: header("Date"),
        agentKey: header(IDEMPOTENCY_HEADER) ?? header("Message-ID"),
      });
      internalDates.push(Number(detail.data.internalDate ?? 0));
    }
    return { ok: true, messages, internalDates, nextPageToken: listing.data.nextPageToken ?? null };
  }

  /**
   * Looks for a message this agent tried to send, by the idempotency key it
   * stamped into the headers. "not_found" is only returned after scanning Sent
   * back past the time of the attempt, so it can be trusted.
   */
  async findSent(idempotencyKey: string, messageId: string, attemptedAt: Date): Promise<ReconcileResult> {
    const cutoff = attemptedAt.getTime() - 10 * 60_000;
    let pageToken: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result = await this.listSent(50, pageToken);
      if (!result.ok) {
        return {
          status: "unavailable",
          reason:
            result.status === 403 || result.status === 401
              ? "Gmail access does not include permission to view sent-mail metadata."
              : "Gmail could not be reached to verify the message.",
        };
      }
      for (let i = 0; i < result.messages.length; i++) {
        const m = result.messages[i];
        if (m.agentKey && (m.agentKey === idempotencyKey || m.agentKey === messageId)) {
          return { status: "found", id: m.id, threadId: m.threadId };
        }
        if (result.internalDates[i] > 0 && result.internalDates[i] < cutoff) return { status: "not_found" };
      }
      if (!result.nextPageToken) return { status: "not_found" };
      pageToken = result.nextPageToken;
    }
    return { status: "unavailable", reason: "Too many sent messages to scan; check your Sent folder manually." };
  }
}

/** Opens the message in the Gmail web UI for the right account. */
export function gmailWebLink(account: string | null, threadId: string | null): string | null {
  if (!threadId) return null;
  const user = account ? encodeURIComponent(account) : "0";
  return `https://mail.google.com/mail/u/${user}/#sent/${encodeURIComponent(threadId)}`;
}
