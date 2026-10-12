import "server-only";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

let cached: SupabaseClient | null = null;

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
  });
  return cached;
}

export type AdminClient = SupabaseClient;
