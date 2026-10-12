import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { env } from "@/lib/env";
import { GMAIL_SCOPES, IDENTITY_SCOPES, type FetchLike } from "./gmail";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

export class GmailNotConfiguredError extends Error {
  constructor() {
    super("Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
    this.name = "GmailNotConfiguredError";
  }
}

/** The user has to go through the consent screen again. */
export class GmailAuthError extends Error {
  constructor(message = "Gmail needs to be reconnected.") {
    super(message);
    this.name = "GmailAuthError";
  }
}

export function gmailRedirectUri(): string {
  return `${env.appUrl}/api/integrations/gmail/callback`;
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Least privilege: sending only, unless the user opts in to sent-mail verification. */
export function requestedScopes(includeMetadata: boolean): string[] {
  return [...IDENTITY_SCOPES, GMAIL_SCOPES.send, ...(includeMetadata ? [GMAIL_SCOPES.metadata] : [])];
}

export function buildAuthUrl(input: { state: string; codeVerifier: string; includeMetadata: boolean; loginHint?: string }): string {
  const clientId = env.googleClientId;
  if (!clientId || !env.googleClientSecret) throw new GmailNotConfiguredError();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: gmailRedirectUri(),
    response_type: "code",
    scope: requestedScopes(input.includeMetadata).join(" "),
    state: input.state,
    code_challenge: pkceChallenge(input.codeVerifier),
    code_challenge_method: "S256",
    access_type: "offline",
    // Always show consent so Google returns a refresh token on reconnect too.
    prompt: "consent",
  });
  if (input.loginHint) params.set("login_hint", input.loginHint);
  return `${AUTH_ENDPOINT}?${params}`;
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

type StoredTokens = { refresh_token: string; access_token: string | null; expires_at: number };

async function tokenRequest(body: Record<string, string>, fetchImpl: FetchLike): Promise<TokenResponse> {
  const clientId = env.googleClientId;
  const clientSecret = env.googleClientSecret;
  if (!clientId || !clientSecret) throw new GmailNotConfiguredError();
  const res = await fetchImpl(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok && !data.error) data.error = `http_${res.status}`;
  return data;
}

export async function exchangeCode(code: string, codeVerifier: string, fetchImpl: FetchLike = fetch): Promise<{
  tokens: StoredTokens;
  scopes: string[];
  email: string;
}> {
  const data = await tokenRequest(
    { grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: gmailRedirectUri() },
    fetchImpl,
  );
  if (data.error || !data.access_token) {
    throw new GmailAuthError(`Google did not issue tokens (${data.error ?? "unknown error"}).`);
  }
  if (!data.refresh_token) {
    throw new GmailAuthError("Google did not return a refresh token. Remove this app's access in your Google account and connect again.");
  }
  const scopes = (data.scope ?? "").split(" ").filter(Boolean);
  if (!scopes.includes(GMAIL_SCOPES.send)) {
    throw new GmailAuthError("Permission to send email was not granted, so Gmail was not connected.");
  }

  const info = await fetchImpl(USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${data.access_token}` },
    signal: AbortSignal.timeout(20_000),
  });
  const profile = (await info.json().catch(() => ({}))) as { email?: string; email_verified?: boolean };
  if (!info.ok || !profile.email) throw new GmailAuthError("Could not read the connected Google account's address.");

  return {
    tokens: {
      refresh_token: data.refresh_token,
      access_token: data.access_token,
      expires_at: Date.now() + (data.expires_in ?? 3600) * 1000,
    },
    scopes,
    email: profile.email,
  };
}

/** Stores the connection. Token material is encrypted before it leaves this process. */
export async function saveConnection(
  admin: SupabaseClient,
  userId: string,
  input: { tokens: StoredTokens; scopes: string[]; email: string },
): Promise<void> {
  const { data, error } = await admin
    .from("integration_connections")
    .upsert(
      {
        user_id: userId,
        provider: "gmail",
        account_identity: input.email,
        scopes: input.scopes,
        status: "connected",
        access_token_expires_at: new Date(input.tokens.expires_at).toISOString(),
        last_error: null,
        connected_at: new Date().toISOString(),
      },
      { onConflict: "user_id,provider" },
    )
    .select("id")
    .single();
  if (error || !data) throw new Error("Could not save the Gmail connection.");
  const secret = await admin
    .from("integration_secrets")
    .upsert({ connection_id: data.id, ciphertext: encryptSecret(JSON.stringify(input.tokens)), updated_at: new Date().toISOString() });
  if (secret.error) throw new Error("Could not store the Gmail credentials.");
}

export type GmailConnection = { id: string; account: string | null; scopes: string[]; canReconcile: boolean };

/**
 * Returns a valid access token for the user's Gmail connection, refreshing it
 * when needed. Marks the connection as needing re-authorisation if Google
 * rejects the refresh token.
 */
export async function getGmailAccess(
  admin: SupabaseClient,
  userId: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ connection: GmailConnection; getAccessToken: () => Promise<string> }> {
  const { data: conn } = await admin
    .from("integration_connections")
    .select("id, account_identity, scopes, status")
    .eq("user_id", userId)
    .eq("provider", "gmail")
    .maybeSingle();
  if (!conn) throw new GmailAuthError("Gmail is not connected.");
  if (conn.status !== "connected") throw new GmailAuthError("Gmail needs to be reconnected.");

  const connection: GmailConnection = {
    id: conn.id,
    account: conn.account_identity,
    scopes: conn.scopes ?? [],
    canReconcile: (conn.scopes ?? []).includes(GMAIL_SCOPES.metadata),
  };

  let cached: StoredTokens | null = null;
  const getAccessToken = async (): Promise<string> => {
    if (!cached) {
      const { data: secret } = await admin.from("integration_secrets").select("ciphertext").eq("connection_id", conn.id).maybeSingle();
      if (!secret) throw new GmailAuthError("Gmail credentials are missing. Reconnect Gmail.");
      cached = JSON.parse(decryptSecret(secret.ciphertext)) as StoredTokens;
    }
    if (cached.access_token && cached.expires_at - Date.now() > 90_000) return cached.access_token;

    const data = await tokenRequest({ grant_type: "refresh_token", refresh_token: cached.refresh_token }, fetchImpl);
    if (data.error === "invalid_grant" || data.error === "invalid_client" || data.error === "unauthorized_client") {
      await admin
        .from("integration_connections")
        .update({ status: "reauth_required", last_error: "Google no longer accepts the stored authorization." })
        .eq("id", conn.id);
      throw new GmailAuthError("Gmail authorization expired or was revoked. Reconnect Gmail.");
    }
    if (data.error || !data.access_token) {
      // Transient (network, 5xx): not a reason to drop the connection.
      throw new Error("Could not refresh Gmail access right now.");
    }
    cached = {
      refresh_token: data.refresh_token ?? cached.refresh_token,
      access_token: data.access_token,
      expires_at: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    await admin
      .from("integration_secrets")
      .update({ ciphertext: encryptSecret(JSON.stringify(cached)), updated_at: new Date().toISOString() })
      .eq("connection_id", conn.id);
    await admin
      .from("integration_connections")
      .update({ access_token_expires_at: new Date(cached.expires_at).toISOString(), last_error: null })
      .eq("id", conn.id);
    return cached.access_token!;
  };

  return { connection, getAccessToken };
}

/** Revokes the grant at Google (best effort) and deletes the stored credentials. */
export async function disconnectGmail(admin: SupabaseClient, userId: string, fetchImpl: FetchLike = fetch): Promise<void> {
  const { data: conn } = await admin
    .from("integration_connections")
    .select("id")
    .eq("user_id", userId)
    .eq("provider", "gmail")
    .maybeSingle();
  if (!conn) return;
  const { data: secret } = await admin.from("integration_secrets").select("ciphertext").eq("connection_id", conn.id).maybeSingle();
  if (secret) {
    try {
      const tokens = JSON.parse(decryptSecret(secret.ciphertext)) as StoredTokens;
      await fetchImpl(REVOKE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.refresh_token }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Local deletion below is what guarantees we can no longer use the account.
    }
  }
  await admin.from("integration_connections").delete().eq("id", conn.id);
}
