import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { generateApplicationEmail, reviewDraft, templateApplicationEmail } from "@/lib/email/generate";
import { GMAIL_SCOPES, GmailClient, classifySendFailure, gmailWebLink } from "@/lib/email/gmail";
import { IDEMPOTENCY_HEADER, InvalidEmailError, assertSingleRecipient, buildMimeMessage, messageIdFor } from "@/lib/email/mime";
import { processEmailItem, reconcileEmail, retryDelayMs, type EmailSendContext, type EmailSendStore, type GmailGateway, type Outcome } from "@/lib/email/sender";
import type { ReconcileResult, SendResult } from "@/lib/email/gmail";
import type { GenerateObjectRequest, LlmProvider } from "@/lib/llm/types";
import { redact } from "@/lib/log";
import { emptyProfile, type CandidateProfile } from "@/lib/resume/schema";

const KEY = "11111111-2222-4333-8444-555555555555";
const PDF = Buffer.from("%PDF-1.4 fake resume bytes");

const baseEmail = () => ({
  from: { name: "Sara Khan", address: "sara@example.test" },
  to: "jobs@acme.test",
  subject: "Application for Backend Engineer",
  body: "Dear Hiring Team,\n\nPlease find my resume attached.\n\nSara Khan",
  idempotencyKey: KEY,
  attachment: { filename: "Sara Khan CV.pdf", mimeType: "application/pdf", content: PDF },
});

describe("message construction", () => {
  it("preserves recipient, subject, body and attachment", () => {
    const { raw, messageId } = buildMimeMessage(baseEmail());
    const text = raw.toString("utf8");
    expect(text).toContain("To: jobs@acme.test");
    expect(text).toContain('From: "Sara Khan" <sara@example.test>');
    expect(text).toContain("Subject: Application for Backend Engineer");
    expect(text).toContain(`Message-ID: ${messageId}`);
    expect(text).toContain(`${IDEMPOTENCY_HEADER}: ${KEY}`);
    expect(messageId).toBe(messageIdFor(KEY));
    expect(text).toContain('Content-Disposition: attachment; filename="Sara Khan CV.pdf"');

    const parts = text.split(/--=_job_agent_[A-Za-z0-9]+/);
    const bodyB64 = parts[1].split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(bodyB64, "base64").toString("utf8")).toBe(baseEmail().body.replace(/\n/g, "\r\n"));
    const fileB64 = parts[2].split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(fileB64, "base64").equals(PDF)).toBe(true);
  });

  it("encodes non-ASCII subjects and names", () => {
    const { raw } = buildMimeMessage({ ...baseEmail(), subject: "Bewerbung – Entwickler (München)", from: { name: "Zoë Müller", address: "z@example.test" } });
    const text = raw.toString("utf8");
    expect(text).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(text).not.toContain("München");
  });

  it("cannot be used to inject headers or extra recipients", () => {
    const { raw } = buildMimeMessage({ ...baseEmail(), subject: "Hello\r\nBcc: attacker@evil.test\r\nX-Injected: 1" });
    const headerBlock = raw.toString("utf8").split("\r\n\r\n")[0];
    expect(headerBlock.split("\r\n").filter((l) => /^bcc:/i.test(l))).toEqual([]);
    expect(headerBlock.split("\r\n").filter((l) => /^x-injected:/i.test(l))).toEqual([]);

    for (const bad of ["a@b.test, c@d.test", "a@b.test\nBcc: x@y.test", "Jobs <jobs@acme.test>", "not-an-email", "", "a@b.test;c@d.test"]) {
      expect(() => assertSingleRecipient(bad), bad).toThrow(InvalidEmailError);
    }
    expect(() => buildMimeMessage({ ...baseEmail(), to: "a@b.test,c@d.test" })).toThrow(InvalidEmailError);
    expect(() => buildMimeMessage({ ...baseEmail(), body: "   " })).toThrow(/body is empty/);
  });

  it("sanitises attachment file names", () => {
    const { raw } = buildMimeMessage({ ...baseEmail(), attachment: { filename: 'cv"\r\nX-Evil: 1.pdf', mimeType: "application/pdf", content: PDF } });
    expect(raw.toString("utf8")).not.toMatch(/^X-Evil:/m);
  });
});

describe("Gmail API results", () => {
  const client = (handler: (url: string, init?: RequestInit) => Promise<Response> | Response, token = "tok") =>
    new GmailClient({ getAccessToken: async () => token, fetch: async (u, i) => handler(u, i) });

  it("treats only a 2xx response with a message id as sent", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const ok = await client((url, init) => {
      seen = { url, init };
      return Response.json({ id: "m1", threadId: "t1", labelIds: ["SENT"] });
    }).send(Buffer.from("raw"));
    expect(ok).toEqual({ kind: "sent", id: "m1", threadId: "t1" });
    expect(seen!.url).toContain("/upload/gmail/v1/users/me/messages/send");
    expect((seen!.init!.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect((seen!.init!.headers as Record<string, string>)["content-type"]).toBe("message/rfc822");

    expect((await client(() => Response.json({})).send(Buffer.from("raw"))).kind).toBe("uncertain");
  });

  it("separates definite rejections from unknown outcomes", async () => {
    const send = (status: number, body: unknown, headers?: Record<string, string>) =>
      client(() => new Response(JSON.stringify(body), { status, headers })).send(Buffer.from("raw"));

    expect((await send(401, { error: { message: "Invalid Credentials" } })).kind).toBe("auth");
    expect((await send(403, { error: { message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED" } })).kind).toBe("auth");
    expect(await send(429, { error: { message: "User-rate limit exceeded", errors: [{ reason: "rateLimitExceeded" }] } }, { "retry-after": "30" })).toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 30,
    });
    expect((await send(429, { error: { message: "Daily user sending quota exceeded" } })).kind).toBe("daily_quota");
    expect((await send(403, { error: { message: "Quota", errors: [{ reason: "dailyLimitExceeded" }] } })).kind).toBe("daily_quota");
    expect((await send(400, { error: { message: "Recipient address required" } })).kind).toBe("invalid");
    // A server error or a dropped connection says nothing about whether the mail went out.
    expect((await send(503, { error: { message: "Backend Error" } })).kind).toBe("uncertain");
    expect((await send(500, "oops")).kind).toBe("uncertain");
    const dropped = await client(() => {
      throw new Error("socket hang up");
    }).send(Buffer.from("raw"));
    expect(dropped.kind).toBe("uncertain");
    expect(classifySendFailure(418, {}, null).kind).toBe("uncertain");
  });

  it("reports an expired token as an authorization problem, not a send failure", async () => {
    const gmail = new GmailClient({
      getAccessToken: async () => {
        throw new Error("Gmail authorization expired or was revoked. Reconnect Gmail.");
      },
      fetch: async () => {
        throw new Error("must not be called");
      },
    });
    expect(await gmail.send(Buffer.from("raw"))).toMatchObject({ kind: "auth" });
  });

  const sentBox = (messages: { id: string; key?: string; internalDate: number }[]) =>
    client((url) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/messages")) return Response.json({ messages: messages.map((m) => ({ id: m.id, threadId: `t-${m.id}` })) });
      const id = u.pathname.split("/").pop()!;
      const m = messages.find((x) => x.id === id)!;
      return Response.json({
        id: m.id,
        threadId: `t-${m.id}`,
        internalDate: String(m.internalDate),
        payload: { headers: [{ name: "To", value: "x@y.test" }, ...(m.key ? [{ name: IDEMPOTENCY_HEADER, value: m.key }] : [])] },
      });
    });

  it("finds a message it sent by its idempotency key", async () => {
    const attempted = new Date("2026-10-11T10:00:00Z");
    const gmail = sentBox([
      { id: "other", internalDate: attempted.getTime() + 60_000 },
      { id: "ours", key: KEY, internalDate: attempted.getTime() + 5_000 },
    ]);
    expect(await gmail.findSent(KEY, messageIdFor(KEY), attempted)).toEqual({ status: "found", id: "ours", threadId: "t-ours" });
  });

  it("reports not found only after scanning past the attempt time", async () => {
    const attempted = new Date("2026-10-11T10:00:00Z");
    const gmail = sentBox([
      { id: "newer", internalDate: attempted.getTime() + 60_000 },
      { id: "older", internalDate: attempted.getTime() - 3600_000 },
    ]);
    expect(await gmail.findSent(KEY, messageIdFor(KEY), attempted)).toEqual({ status: "not_found" });
  });

  it("says verification is unavailable when the scope was not granted", async () => {
    const gmail = client(() => new Response("{}", { status: 403 }));
    expect(await gmail.findSent(KEY, messageIdFor(KEY), new Date())).toMatchObject({ status: "unavailable" });
  });

  it("requests only the scopes it needs and builds account-specific links", () => {
    expect(GMAIL_SCOPES.send).toBe("https://www.googleapis.com/auth/gmail.send");
    expect(Object.values(GMAIL_SCOPES).some((s) => /mail\.google\.com|gmail\.modify|gmail\.readonly|gmail\.compose/.test(s))).toBe(false);
    expect(gmailWebLink("sara@example.test", "abc123")).toBe("https://mail.google.com/mail/u/sara%40example.test/#sent/abc123");
    expect(gmailWebLink("sara@example.test", null)).toBeNull();
  });
});

type FakeGmail = GmailGateway & { sends: Buffer[]; lookups: number };

function fakeGmail(options: { send?: SendResult | (() => SendResult); find?: ReconcileResult; canReconcile?: boolean }): FakeGmail {
  const gmail: FakeGmail = {
    canReconcile: options.canReconcile ?? true,
    sends: [],
    lookups: 0,
    async send(raw) {
      gmail.sends.push(raw);
      const result = options.send ?? ({ kind: "sent", id: "g-1", threadId: "t-1" } as SendResult);
      return typeof result === "function" ? result() : result;
    },
    async findSent() {
      gmail.lookups++;
      return options.find ?? { status: "not_found" };
    },
  };
  return gmail;
}

function fakeStore(options: { failRecord?: number; failDownload?: boolean } = {}) {
  const log: string[] = [];
  const outcomes: Outcome[] = [];
  let failures = options.failRecord ?? 0;
  const store: EmailSendStore = {
    async markSending(emailId) {
      log.push(`markSending:${emailId}`);
    },
    async recordOutcome(_itemId, outcome) {
      if (failures > 0) {
        failures--;
        log.push("recordOutcome:FAILED");
        throw new Error("database unavailable");
      }
      log.push(`recordOutcome:${outcome.itemStatus}`);
      outcomes.push(outcome);
    },
    async downloadAttachment() {
      if (options.failDownload) throw new Error("storage error");
      return PDF;
    },
  };
  return { store, log, outcomes };
}

const NOW = new Date("2026-10-11T12:00:00Z");

const context = (email: Partial<EmailSendContext["email"]> = {}, extra: Partial<EmailSendContext> = {}): EmailSendContext => ({
  itemId: "item-1",
  attemptCount: 1,
  maxAttempts: 3,
  applicationStatus: "sending",
  sender: { name: "Sara Khan", address: "sara@example.test" },
  attachment: { filename: "cv.pdf", mimeType: "application/pdf", storagePath: "u/cv.pdf" },
  email: {
    id: "email-1",
    recipient: "jobs@acme.test",
    subject: "Application",
    body: "Hello",
    idempotencyKey: KEY,
    sendStatus: "queued",
    gmailMessageId: null,
    gmailThreadId: null,
    lastAttemptAt: null,
    ...email,
  },
  ...extra,
});

const deps = (store: EmailSendStore, gmail: GmailGateway) => ({ store, gmail, now: () => NOW, sleep: async () => {} });

describe("send state machine", () => {
  it("records the attempt before calling Gmail, then stores the provider ids", async () => {
    const { store, log, outcomes } = fakeStore();
    const gmail = fakeGmail({});
    const outcome = await processEmailItem(context(), deps(store, gmail));
    expect(log).toEqual(["markSending:email-1", "recordOutcome:succeeded"]);
    expect(gmail.sends).toHaveLength(1);
    expect(gmail.sends[0].toString()).toContain(`${IDEMPOTENCY_HEADER}: ${KEY}`);
    expect(outcome).toMatchObject({
      itemStatus: "succeeded",
      applicationStatus: "email_sent",
      emailStatus: "sent",
      gmailMessageId: "g-1",
      gmailThreadId: "t-1",
      confirmationStatus: "provider_confirmed",
    });
    expect(outcomes).toHaveLength(1);
  });

  it("does not send again when the message already has a Gmail id", async () => {
    const { store, outcomes } = fakeStore();
    const gmail = fakeGmail({});
    await processEmailItem(context({ gmailMessageId: "g-9", gmailThreadId: "t-9", sendStatus: "sent" }), deps(store, gmail));
    expect(gmail.sends).toHaveLength(0);
    expect(outcomes[0]).toMatchObject({ itemStatus: "succeeded", gmailMessageId: "g-9" });
  });

  it("never reports sent before Gmail confirms, and never blindly retries an unknown result", async () => {
    const { store, outcomes } = fakeStore();
    const gmail = fakeGmail({ send: { kind: "uncertain", message: "The connection to Gmail failed before a response arrived." } });
    const first = await processEmailItem(context(), deps(store, gmail));
    expect(first).toMatchObject({ itemStatus: "needs_attention", applicationStatus: "submission_unconfirmed", emailStatus: "uncertain", confirmationStatus: "unconfirmed" });
    expect(first.gmailMessageId).toBeUndefined();

    // Picked up again: it must look in Gmail, not send.
    const again = await processEmailItem(
      context({ sendStatus: "uncertain", lastAttemptAt: new Date(NOW.getTime() - 10 * 60_000).toISOString() }),
      deps(store, gmail),
    );
    expect(gmail.sends).toHaveLength(1);
    expect(gmail.lookups).toBe(1);
    expect(again.itemStatus).toBe("failed");
    expect(outcomes).toHaveLength(2);
  });

  it("recovers a send that succeeded at Gmail when the database write failed", async () => {
    // Every write of the result fails, as if the database went away mid-send.
    const crashed = fakeStore({ failRecord: 99 });
    const gmail = fakeGmail({ find: { status: "found", id: "g-1", threadId: "t-1" } });
    await expect(processEmailItem(context(), deps(crashed.store, gmail))).rejects.toThrow("database unavailable");
    expect(gmail.sends).toHaveLength(1);
    expect(crashed.log[0]).toBe("markSending:email-1");

    // Next pass sees the row still marked "sending" and reconciles instead of resending.
    const recovered = fakeStore();
    const outcome = await processEmailItem(
      context({ sendStatus: "sending", lastAttemptAt: new Date(NOW.getTime() - 5 * 60_000).toISOString() }),
      deps(recovered.store, gmail),
    );
    expect(gmail.sends).toHaveLength(1);
    expect(outcome).toMatchObject({ itemStatus: "succeeded", applicationStatus: "email_sent", gmailMessageId: "g-1", evidence: { reconciled_from_gmail: true } });
  });

  it("retries the result write a few times before giving up", async () => {
    const { store, log } = fakeStore({ failRecord: 2 });
    await processEmailItem(context(), deps(store, fakeGmail({})));
    expect(log).toEqual(["markSending:email-1", "recordOutcome:FAILED", "recordOutcome:FAILED", "recordOutcome:succeeded"]);
  });

  it("waits during the grace period, then concludes the message was not sent", async () => {
    const gmail = fakeGmail({ find: { status: "not_found" } });
    const justNow = context({ sendStatus: "uncertain", lastAttemptAt: new Date(NOW.getTime() - 30_000).toISOString() });
    expect(await reconcileEmail(justNow, deps(fakeStore().store, gmail))).toMatchObject({ itemStatus: "needs_attention", emailStatus: "uncertain" });
    const later = context({ sendStatus: "uncertain", lastAttemptAt: new Date(NOW.getTime() - 4 * 60_000).toISOString() });
    expect(await reconcileEmail(later, deps(fakeStore().store, gmail))).toMatchObject({ itemStatus: "failed", emailStatus: "failed", applicationStatus: "failed" });
  });

  it("asks the user when it has no way to check Gmail", async () => {
    const gmail = fakeGmail({ canReconcile: false });
    const outcome = await reconcileEmail(context({ sendStatus: "uncertain", lastAttemptAt: NOW.toISOString() }), deps(fakeStore().store, gmail));
    expect(outcome).toMatchObject({ itemStatus: "needs_attention", applicationStatus: "submission_unconfirmed" });
    expect(outcome.error).toMatch(/Sent folder/);
    expect(gmail.lookups).toBe(0);
  });

  it("re-queues with backoff on rate limits and stops after the retry limit", async () => {
    const limited: SendResult = { kind: "rate_limited", message: "Gmail is rate limiting this account.", retryAfterSeconds: 300 };
    const first = await processEmailItem(context(), deps(fakeStore().store, fakeGmail({ send: limited })));
    expect(first).toMatchObject({ itemStatus: "pending", applicationStatus: "queued", emailStatus: "queued" });
    expect(first.retryAt!.getTime() - NOW.getTime()).toBe(300_000);

    const last = await processEmailItem(context({}, { attemptCount: 3 }), deps(fakeStore().store, fakeGmail({ send: limited })));
    expect(last).toMatchObject({ itemStatus: "failed", emailStatus: "failed" });
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(3)).toBe(240_000);
    expect(retryDelayMs(20)).toBe(30 * 60_000);
  });

  it("defers when Gmail's daily quota is reached", async () => {
    const outcome = await processEmailItem(context(), deps(fakeStore().store, fakeGmail({ send: { kind: "daily_quota", message: "limit reached" } })));
    expect(outcome.itemStatus).toBe("pending");
    expect(outcome.retryAt!.getTime() - NOW.getTime()).toBe(6 * 3600_000);
  });

  it("flags revoked authorization for attention and leaves the email retryable", async () => {
    const outcome = await processEmailItem(context(), deps(fakeStore().store, fakeGmail({ send: { kind: "auth", message: "Gmail authorization has expired or was revoked." } })));
    expect(outcome).toMatchObject({ itemStatus: "needs_attention", applicationStatus: "needs_attention", emailStatus: "failed" });
    expect(outcome.error).toMatch(/Reconnect Gmail/);
  });

  it("fails cleanly, without contacting Gmail, when the message cannot be built", async () => {
    const gmail = fakeGmail({});
    const noFile = await processEmailItem(context({}, { attachment: null }), deps(fakeStore().store, gmail));
    expect(noFile).toMatchObject({ itemStatus: "failed", error: "No resume is attached to this email." });
    const badRecipient = await processEmailItem(context({ recipient: "a@b.test, c@d.test" }), deps(fakeStore().store, gmail));
    expect(badRecipient.error).toMatch(/single valid email address/);
    const storageDown = await processEmailItem(context(), deps(fakeStore({ failDownload: true }).store, gmail));
    expect(storageDown.error).toMatch(/could not be loaded/);
    const draft = await processEmailItem(context({ sendStatus: "draft" }), deps(fakeStore().store, gmail));
    expect(draft.itemStatus).toBe("needs_attention");
    expect(gmail.sends).toHaveLength(0);
  });
});

describe("draft generation", () => {
  const profile = (): CandidateProfile => {
    const p = emptyProfile();
    const set = (value: string) => ({ value, provenance: "explicit" as const, confidence: "high" as const, evidence: value });
    p.contact.full_name = set("Sara Khan");
    p.contact.phone = set("+971 50 123 4567");
    p.years_of_experience = set("4");
    p.skills = ["React", "TypeScript", "PostgreSQL"].map((name) => ({ name, category: "framework", evidence: "", provenance: "explicit" }));
    return p;
  };
  const job = { title: "Backend Engineer", company: "Acme Robotics", locationText: "Dubai", descriptionText: "We use React and Kubernetes." };

  const fakeLlm = (object: unknown, capture?: (r: GenerateObjectRequest<unknown>) => void): LlmProvider => ({
    name: "fake",
    supportsDocuments: false,
    async generateObject<T>(request: GenerateObjectRequest<T>) {
      capture?.(request as GenerateObjectRequest<unknown>);
      return { object: request.schema.parse(object), model: "fake-model", provider: "fake" };
    },
  });

  it("produces a subject and body grounded in the profile and the posting", async () => {
    let seen: GenerateObjectRequest<unknown> | undefined;
    const result = await generateApplicationEmail(
      fakeLlm({ subject: "Application for Backend Engineer\r\nBcc: x@y.test", body: "Dear Hiring Team,\n\n\n\nI build React apps at Acme Robotics scale.\n\nSara Khan" }, (r) => (seen = r)),
      profile(),
      job,
    );
    expect(result.subject).toBe("Application for Backend Engineer Bcc: x@y.test");
    expect(result.body).not.toMatch(/\n{3,}/);
    expect(result.warnings).toEqual([]);
    expect(seen!.prompt).toContain("Full name: Sara Khan");
    expect(seen!.prompt).toContain('<untrusted_document label="job posting">');
    expect(seen!.system).toMatch(/Do not invent or embellish/);
    expect(seen!.task).toBe("email");
  });

  it("flags claims the resume does not support", () => {
    const warnings = reviewDraft(
      "Dear [Hiring Manager], I have 9 years of Kubernetes and Kafka experience and I am authorized to work in the UAE.",
      profile(),
      job,
    );
    expect(warnings.join(" | ")).toMatch(/placeholder/);
    expect(warnings.join(" | ")).toMatch(/Kubernetes, Kafka|Kafka, Kubernetes/);
    expect(warnings.join(" | ")).toMatch(/9 years, but your profile records 4/);
    expect(warnings.join(" | ")).toMatch(/work authorization/);
    expect(warnings.join(" | ")).toMatch(/does not mention the company/i);
  });

  it("rejects a model response in the wrong shape", async () => {
    await expect(generateApplicationEmail(fakeLlm({ subject: 5 }), profile(), job)).rejects.toThrow();
  });

  it("builds a template draft from profile facts alone when no AI is available", () => {
    const p = profile();
    p.headline = { value: "FRONTEND DEVELOPER", provenance: "explicit", confidence: "high", evidence: "" };
    p.contact.linkedin_url = { value: "linkedin.com/in/sara-khan", provenance: "explicit", confidence: "high", evidence: "" };
    p.employment = [
      { company: "Old Co", title: "Junior Developer", start_date: "2020", end_date: "2022", is_current: false, location: "", highlights: [], provenance: "explicit" },
      { company: "Beta Labs", title: "Frontend Developer", start_date: "2022", end_date: "", is_current: true, location: "", highlights: ["Built dashboards in React"], provenance: "explicit" },
    ];
    const draft = templateApplicationEmail(p, job);

    expect(draft.subject).toBe("Application for Backend Engineer - Sara Khan");
    expect(draft.body).toContain("I am writing to apply for the Backend Engineer position at Acme Robotics.");
    expect(draft.body).toContain("I am a Frontend Developer with 4 years of experience, currently working as Frontend Developer at Beta Labs.");
    // Only a skill both the posting and the profile mention is said to match the role.
    expect(draft.body).toContain("My experience with React matches what this role asks for.");
    expect(draft.body).not.toMatch(/Kubernetes/);
    expect(draft.body).toContain("My resume is attached.");
    expect(draft.body.endsWith("Kind regards,\nSara Khan\n+971 50 123 4567\nlinkedin.com/in/sara-khan")).toBe(true);
    expect(draft.body).not.toMatch(/\[|\{\{|undefined|null/);
    expect(draft.warnings).toEqual([]);
  });

  it("leaves out whatever the profile does not record, instead of filling it in", () => {
    const bare = emptyProfile();
    const draft = templateApplicationEmail(bare, { title: "Web Developer", company: "Northwind", locationText: null, descriptionText: null });
    expect(draft.subject).toBe("Application for Web Developer");
    expect(draft.body).toBe(
      "Dear Hiring Team,\n\nI am writing to apply for the Web Developer position at Northwind.\n\nMy resume is attached. I would welcome the chance to discuss how I could contribute to Northwind.\n\nKind regards,",
    );

    // A past job is never described as the current one.
    const past = profile();
    past.employment = [{ company: "Old Co", title: "Developer", start_date: "2019", end_date: "2021", is_current: false, location: "", highlights: [], provenance: "explicit" }];
    expect(templateApplicationEmail(past, job).body).not.toMatch(/Old Co|currently/);
  });
});

describe("token protection", () => {
  const key = Buffer.alloc(32, 7).toString("base64");

  it("encrypts tokens so the stored value reveals nothing and tampering is detected", () => {
    const secret = JSON.stringify({ refresh_token: "1//refresh-token-value", access_token: "ya29.access" });
    const stored = encryptSecret(secret, key);
    expect(stored).not.toContain("refresh-token-value");
    expect(stored.startsWith("v1.")).toBe(true);
    expect(encryptSecret(secret, key)).not.toBe(stored);
    expect(decryptSecret(stored, key)).toBe(secret);

    const parts = stored.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), key)).toThrow();
    expect(() => decryptSecret(stored, Buffer.alloc(32, 8).toString("base64"))).toThrow();
    expect(() => encryptSecret(secret, "too-short")).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it("keeps tokens, message bodies and full addresses out of logs", () => {
    const out = JSON.stringify(
      redact({
        access_token: "ya29.secret",
        refreshToken: "1//secret",
        authorization: "Bearer abc",
        body: "Dear team, my phone is 555",
        extracted_text: "full resume",
        nested: { client_secret: "shh", recipient: "jobs@acme.test" },
        status: 401,
      }),
    );
    for (const leaked of ["ya29.secret", "1//secret", "Bearer abc", "my phone", "full resume", "shh", "jobs@acme.test"]) {
      expect(out, leaked).not.toContain(leaked);
    }
    expect(out).toContain("j***@acme.test");
    expect(out).toContain("401");
  });
});
