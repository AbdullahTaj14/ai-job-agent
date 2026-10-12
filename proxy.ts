import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/login", "/signup", "/auth", "/setup"];

/**
 * Runs before every page request: keeps the Supabase session cookie fresh and
 * makes an optimistic redirect for signed-out visitors. This is a convenience,
 * not the security boundary: every page, action and route handler re-verifies
 * the session itself, and the database enforces row-level security.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Looked up by name at run time: a literal process.env.NEXT_PUBLIC_* reference
  // is replaced at build time and would freeze whatever the build machine had.
  const env = (name: string) => process.env[name] || undefined;
  const url = env("NEXT_PUBLIC_SUPABASE_URL");
  const key = env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") ?? env("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const isApi = path.startsWith("/api/");

  if (!url || !key) {
    if (path !== "/setup" && !isApi) return NextResponse.redirect(new URL("/setup", request.url));
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  // getUser() validates the token with the auth server and refreshes it when needed.
  const { data } = await supabase.auth.getUser();
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  const redirectTo = (target: string) => {
    const redirect = NextResponse.redirect(new URL(target, request.url));
    // Carry over any refreshed session cookies.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  };

  if (!data.user && !isPublic && !isApi) return redirectTo("/login");
  if (data.user && (path === "/login" || path === "/signup")) return redirectTo("/dashboard");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
