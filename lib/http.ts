import "server-only";
import { connection } from "next/server";
import { z } from "zod";
import { UnauthorizedError } from "@/lib/auth/dal";
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Mutating route handlers must be called from our own origin. Together with
 * SameSite=Lax session cookies this closes cross-site request forgery.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const expected = new Set([new URL(env.appUrl).origin, new URL(request.url).origin]);
  if (!origin || !expected.has(origin)) {
    throw new HttpError(403, "Cross-origin request refused.", "bad_origin");
  }
}

export async function enforceRateLimit(bucket: string, max: number, windowSeconds: number): Promise<void> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("check_rate_limit", {
    p_bucket: bucket,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new HttpError(500, "Could not verify the request rate.");
  if (data !== true) throw new HttpError(429, "Too many requests. Please wait a moment and try again.", "rate_limited");
}

type Handler<C> = (request: Request, context: C) => Promise<Response>;

/** Uniform error handling: callers get a safe message, details go to the log. */
export function api<C>(handler: Handler<C>): Handler<C> {
  return async (request, context) => {
    try {
      // Every API route depends on the caller, so none may be prerendered at build time.
      await connection();
      if (request.method !== "GET" && request.method !== "HEAD") assertSameOrigin(request);
      return await handler(request, context);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return Response.json({ error: "Not signed in." }, { status: 401 });
      }
      if (err instanceof HttpError) {
        return Response.json({ error: err.message, code: err.code }, { status: err.status });
      }
      if (err instanceof z.ZodError) {
        return Response.json({ error: "Invalid request.", issues: z.flattenError(err).fieldErrors }, { status: 400 });
      }
      log.error("api.unhandled", { path: new URL(request.url).pathname, error: err as Error });
      return Response.json({ error: "Something went wrong on the server." }, { status: 500 });
    }
  };
}

export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new HttpError(400, "Request body must be JSON.");
  }
  return schema.parse(raw);
}

/** Turns the coded exceptions raised by our SQL functions into user-facing messages. */
export function describeDbError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("ALREADY_APPLIED")) return "You have already applied to this job.";
  if (m.includes("PRIOR_ATTEMPT_UNRESOLVED"))
    return "A previous attempt for this job is still in progress or unconfirmed. Resolve it before applying again.";
  if (m.includes("JOB_NOT_FOUND")) return "That job is not in your results.";
  if (m.includes("NOT_READY:")) return m.slice(m.indexOf("NOT_READY:") + 10).trim().replace(/^./, (c) => c.toUpperCase()) + ".";
  if (m.includes("BATCH_NOT_APPROVED")) return "Approve the batch before starting it.";
  if (m.includes("BATCH_NOT_APPROVABLE")) return "This batch can no longer be approved.";
  if (m.includes("BATCH_NOT_CANCELLABLE")) return "This batch has already finished.";
  if (m.includes("ITEM_NOT_RETRYABLE")) return "This item cannot be retried automatically. Resolve its status first.";
  if (m.includes("ITEM_NOT_EXCLUDABLE")) return "This item has already started.";
  if (m.includes("INVALID_STATUS_TRANSITION")) return "That status change is not allowed from the current status.";
  if (m.includes("NOT_RESTORABLE:")) return m.slice(m.indexOf("NOT_RESTORABLE:") + 15).trim().replace(/^./, (c) => c.toUpperCase()) + ", so it cannot be restored.";
  if (m.includes("NOT_RESOLVABLE")) return "This application is not waiting for confirmation.";
  if (m.includes("EMPTY_BATCH")) return "Select at least one application.";
  return "The request could not be completed.";
}
