"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { env } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; message?: string; email?: string } | undefined;

const Credentials = z.object({
  email: z.email("Enter a valid email address.").trim().toLowerCase().max(254),
  password: z.string().min(1, "Enter your password.").max(200),
});

const NewAccount = Credentials.extend({
  password: z.string().min(10, "Use at least 10 characters.").max(200),
});

export async function signIn(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = Credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message, email: String(formData.get("email") ?? "") };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    // One message for every failure, so the form does not reveal which accounts exist.
    const unconfirmed = /confirm/i.test(error.message);
    return {
      error: unconfirmed ? "Confirm your email address first, using the link we sent you." : "Email or password is incorrect.",
      email: parsed.data.email,
    };
  }
  redirect("/dashboard");
}

export async function signUp(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = NewAccount.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message, email: String(formData.get("email") ?? "") };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    options: { emailRedirectTo: `${env.appUrl}/auth/confirm` },
  });
  if (error) {
    return { error: /registered|exists/i.test(error.message) ? "Could not create the account. Try signing in instead." : "Could not create the account. Please try again.", email: parsed.data.email };
  }
  if (data.session) redirect("/onboarding");
  return { message: "Check your inbox for a confirmation link, then sign in.", email: parsed.data.email };
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
