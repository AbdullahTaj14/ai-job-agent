/**
 * Builds the RFC 5322 message handed to Gmail. Header values are sanitised so
 * that nothing from a job posting or an AI draft can inject extra headers or recipients.
 */

export class InvalidEmailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEmailError";
  }
}

const SINGLE_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Exactly one plain address: no lists, no display names, no line breaks. */
export function assertSingleRecipient(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 254 || !SINGLE_ADDRESS.test(trimmed)) {
    throw new InvalidEmailError("The recipient must be a single valid email address.");
  }
  return trimmed;
}

const stripBreaks = (s: string) => s.replace(/[\r\n\u0085\u2028\u2029]+/g, " ").trim();

function encodeHeaderText(value: string): string {
  const clean = stripBreaks(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  // RFC 2047 encoded-words, split so each stays within the 75 character limit.
  const out: string[] = [];
  let chunk = "";
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, "utf8") > 39) {
      out.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) out.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
  return out.join("\r\n ");
}

function displayName(name: string): string {
  const clean = stripBreaks(name).replace(/["\\<>]/g, "");
  if (!clean) return "";
  return /^[\x20-\x7e]*$/.test(clean) ? `"${clean}"` : encodeHeaderText(clean);
}

const wrapBase64 = (buf: Buffer) => buf.toString("base64").replace(/.{1,76}/g, "$&\r\n").trimEnd();

function safeFilename(name: string): string {
  const base = stripBreaks(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120);
  return base || "resume";
}

export type OutgoingEmail = {
  from: { name?: string | null; address: string };
  to: string;
  subject: string;
  body: string;
  /** Stable per application attempt; lets a sent message be found again in Gmail. */
  idempotencyKey: string;
  attachment?: { filename: string; mimeType: string; content: Buffer } | null;
  date?: Date;
};

export const MESSAGE_ID_DOMAIN = "job-agent.invalid";
export const IDEMPOTENCY_HEADER = "X-Job-Agent-Key";

export function messageIdFor(idempotencyKey: string): string {
  return `<${idempotencyKey.replace(/[^A-Za-z0-9-]/g, "")}@${MESSAGE_ID_DOMAIN}>`;
}

export function buildMimeMessage(email: OutgoingEmail): { raw: Buffer; messageId: string } {
  const to = assertSingleRecipient(email.to);
  const fromAddress = assertSingleRecipient(email.from.address);
  const subject = stripBreaks(email.subject);
  if (!subject) throw new InvalidEmailError("The subject is empty.");
  if (!email.body.trim()) throw new InvalidEmailError("The message body is empty.");

  const messageId = messageIdFor(email.idempotencyKey);
  const name = email.from.name ? displayName(email.from.name) : "";
  const boundary = `=_job_agent_${email.idempotencyKey.replace(/[^A-Za-z0-9]/g, "").slice(0, 32)}`;
  const body = email.body.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");

  const headers = [
    `From: ${name ? `${name} <${fromAddress}>` : fromAddress}`,
    `To: ${to}`,
    `Subject: ${encodeHeaderText(subject)}`,
    `Date: ${(email.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${messageId}`,
    `${IDEMPOTENCY_HEADER}: ${email.idempotencyKey.replace(/[^A-Za-z0-9-]/g, "")}`,
    "MIME-Version: 1.0",
  ];

  const textPart = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrapBase64(Buffer.from(body, "utf8"))];

  if (!email.attachment) {
    return { raw: Buffer.from([...headers, ...textPart, ""].join("\r\n"), "utf8"), messageId };
  }

  const filename = safeFilename(email.attachment.filename);
  const asciiName = filename.replace(/[^\x20-\x7e]/g, "_");
  const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(email.attachment.mimeType) ? email.attachment.mimeType : "application/octet-stream";
  const parts = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    ...textPart,
    `--${boundary}`,
    `Content-Type: ${mimeType}; name="${asciiName}"`,
    `Content-Disposition: attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(email.attachment.content),
    `--${boundary}--`,
    "",
  ];
  return { raw: Buffer.from(parts.join("\r\n"), "utf8"), messageId };
}
