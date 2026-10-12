import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requireUserApi } from "@/lib/auth/dal";
import { GmailAuthError, exchangeCode, saveConnection } from "@/lib/email/oauth";
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";

const COOKIE = "gmail_oauth";

const sameString = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Google redirects here after consent. Tokens are exchanged server-side and stored encrypted. */
export async function GET(request: Request) {
  const done = (code: string) => NextResponse.redirect(new URL(`/settings?gmail=${code}#gmail`, env.appUrl));
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const raw = jar.get(COOKIE)?.value;
  jar.delete({ name: COOKIE, path: "/api/integrations/gmail" });

  let user;
  try {
    user = await requireUserApi();
  } catch {
    return NextResponse.redirect(new URL("/login", env.appUrl));
  }

  if (params.get("error")) return done(params.get("error") === "access_denied" ? "denied" : "error");

  let saved: { state: string; codeVerifier: string; userId: string } | null = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const state = params.get("state") ?? "";
  const code = params.get("code");
  // The state must match what this browser was given, for this signed-in user.
  if (!saved || !code || !sameString(saved.state, state) || saved.userId !== user.id) return done("state_mismatch");

  try {
    const result = await exchangeCode(code, saved.codeVerifier);
    const admin = createAdminClient();
    await saveConnection(admin, user.id, result);
    await admin.from("audit_logs").insert({
      user_id: user.id,
      action: "gmail.connected",
      resource_type: "integration",
      resource_id: "gmail",
      metadata: { scopes: result.scopes.filter((s) => s.includes("gmail")) },
    });
    return done("connected");
  } catch (err) {
    if (err instanceof GmailAuthError) {
      log.warn("gmail.connect_refused", { reason: err.message });
      return done(
        /refresh token/i.test(err.message)
          ? "no_refresh_token"
          : /send email was not granted/i.test(err.message)
            ? "scope_missing"
            : // Google names the setting that is wrong; pass that on instead of a generic failure.
              /\(invalid_client\)/.test(err.message)
              ? "bad_secret"
              : /\(redirect_uri_mismatch\)/.test(err.message)
                ? "redirect_mismatch"
                : "error",
      );
    }
    log.error("gmail.connect_failed", { error: err as Error });
    return done("error");
  }
}
