import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env, isValidEncryptionKey } from "@/lib/env";

/**
 * AES-256-GCM envelope for secrets at rest (OAuth tokens).
 * Format: v1.<iv>.<auth tag>.<ciphertext>, each part base64url.
 */
const VERSION = "v1";

export class EncryptionNotConfiguredError extends Error {
  constructor() {
    super("TOKEN_ENCRYPTION_KEY is missing or is not 32 bytes of base64.");
    this.name = "EncryptionNotConfiguredError";
  }
}

function getKey(explicit?: string): Buffer {
  const raw = explicit ?? env.tokenEncryptionKey;
  if (!isValidEncryptionKey(raw)) throw new EncryptionNotConfiguredError();
  return Buffer.from(raw as string, "base64");
}

export function encryptSecret(plaintext: string, key?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(key), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(
    ".",
  );
}

export function decryptSecret(envelope: string, key?: string): string {
  const [version, iv, tag, data] = envelope.split(".");
  if (version !== VERSION || !iv || !tag || !data) {
    throw new Error("Unrecognised secret envelope.");
  }
  const decipher = createDecipheriv("aes-256-gcm", getKey(key), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

export function sha256Hex(input: Buffer | string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
