/**
 * Structured logging that cannot leak secrets or personal documents: values
 * under sensitive keys are dropped and long strings are truncated.
 */
const SENSITIVE_KEY =
  /token|secret|password|authorization|cookie|api[_-]?key|ciphertext|refresh|body|extracted_text|resume_text|raw|content/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function redact(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    const masked = value.replace(EMAIL, (m) => `${m[0]}***@${m.split("@")[1]}`);
    return masked.length > 300 ? `${masked.slice(0, 300)}…[${masked.length} chars]` : masked;
  }
  if (depth > 4) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: redact(value.message) };
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function write(level: "info" | "warn" | "error", event: string, meta?: Record<string, unknown>) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...(redact(meta ?? {}) as object) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  info: (event: string, meta?: Record<string, unknown>) => write("info", event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => write("warn", event, meta),
  error: (event: string, meta?: Record<string, unknown>) => write("error", event, meta),
};
