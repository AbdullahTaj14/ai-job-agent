import "server-only";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

let cached: SupabaseClient | null = null;
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Service-role client. Bypasses row-level security, so it is only used by the
 * worker and by server code that has already authenticated the caller and
 * scopes every query by that user's id. Never import this from a Client Component.
 */
export function createAdminClient(): SupabaseClient {
  if (cached) return cached;
  const url = env.supabaseUrl;
  const key = env.supabaseSecretKey;
  if (!url || !key) {
    throw new Error("Supabase service access is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY.");
  }
  cached = createSupabaseClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    // A request left hanging (for example on a connection that died while the computer slept)
    // must fail so the caller can try again, rather than stall the worker for good.
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) }) },
  });
  return cached;
}

export type AdminClient = SupabaseClient;
