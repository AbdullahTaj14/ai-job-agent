import { Suspense } from "react";
import { signOut } from "@/app/(auth)/actions";
import { AutomationControls } from "@/components/automation-controls";
import { SidebarBrand, SidebarNav } from "@/components/sidebar";
import { PageSkeleton, Skeleton, buttonClass } from "@/components/ui";
import { getContext } from "@/lib/data";

/** Reads the session, so it sits behind its own Suspense boundary and never blocks the shell. */
async function SidebarFooter() {
  const { user, prefs } = await getContext();
  return (
    <div className="space-y-3 border-t border-border px-4 py-3">
      <AutomationControls paused={prefs.automation_paused} stopped={prefs.emergency_stop} />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-muted" title={user.email}>
          {user.email}
        </span>
        <form action={signOut}>
          <button type="submit" className={buttonClass("ghost", "sm")}>
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col border-b border-border bg-surface md:sticky md:top-0 md:h-dvh md:w-60 md:border-r md:border-b-0">
        <SidebarBrand />
        <div className="min-h-0 flex-1 md:overflow-y-auto">
          <Suspense fallback={<div className="h-10" />}>
            <SidebarNav />
          </Suspense>
        </div>
        <div className="hidden md:block">
          <Suspense fallback={<div className="border-t border-border px-4 py-3"><Skeleton className="h-16 w-full" /></div>}>
            <SidebarFooter />
          </Suspense>
        </div>
      </aside>
      <main id="main" className="min-w-0 flex-1 px-5 py-7 md:px-10 md:py-9">
        <div className="mx-auto w-full max-w-6xl">
          <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
        </div>
      </main>
    </div>
  );
}
