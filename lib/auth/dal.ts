import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { isCoreConfigured } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

export type SessionUser = { id: string; email: string };

/**
 * Verifies the session with the auth server (not just the cookie) and returns
 * the minimum the app needs. Memoised per render pass.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Touch the request first. Without this, a build with no configuration would
  // prerender the "not configured" outcome and serve it to everyone forever.
  await connection();
  if (!isCoreConfigured()) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? "" };
});

/** For pages and Server Actions: redirects when there is no valid session. */
export async function requireUser(): Promise<SessionUser> {
  await connection();
  if (!isCoreConfigured()) redirect("/setup");
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}

export class UnauthorizedError extends Error {
  constructor() {
    super("Not signed in.");
    this.name = "UnauthorizedError";
  }
}

/** For Route Handlers: throws instead of redirecting. */
export async function requireUserApi(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new UnauthorizedError();
  return user;
}
