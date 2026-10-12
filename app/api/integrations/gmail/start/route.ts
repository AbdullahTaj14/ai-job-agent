import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requireUserApi } from "@/lib/auth/dal";
import { randomToken } from "@/lib/crypto";
import { GmailNotConfiguredError, buildAuthUrl } from "@/lib/email/oauth";
import { env, isValidEncryptionKey } from "@/lib/env";

const COOKIE = "gmail_oauth";

/** Starts Google's OAuth consent flow. State and the PKCE verifier stay in an httpOnly cookie. */
export async function GET(request: Request) {
  const fail = (code: string) => NextResponse.redirect(new URL(`/settings?gmail=${code}#gmail`, env.appUrl));
  let user;
  try {
    user = await requireUserApi();
  } catch {
    return NextResponse.redirect(new URL("/login", env.appUrl));
  }
  if (!isValidEncryptionKey(env.tokenEncryptionKey)) return fail("no_encryption_key");

  const includeMetadata = new URL(request.url).searchParams.get("verify") === "1";
  const state = randomToken(24);
  const codeVerifier = randomToken(48);

  let url: string;
  try {
    url = buildAuthUrl({ state, codeVerifier, includeMetadata });
  } catch (err) {
    return fail(err instanceof GmailNotConfiguredError ? "not_configured" : "error");
  }

  const jar = await cookies();
  jar.set(COOKIE, JSON.stringify({ state, codeVerifier, userId: user.id }), {
    httpOnly: true,
    secure: env.appUrl.startsWith("https://"),
    // Lax, so the cookie is sent when Google redirects the browser back to us.
    sameSite: "lax",
    path: "/api/integrations/gmail",
    maxAge: 600,
  });
  return NextResponse.redirect(url);
}
