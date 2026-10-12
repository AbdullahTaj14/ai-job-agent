import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Badge, Card, PageSkeleton, buttonClass } from "@/components/ui";
import { getSetupStatus, isCoreConfigured } from "@/lib/env";

export const metadata: Metadata = { title: "Setup" };

async function SetupStatus() {
  // Read configuration at request time, so the page reflects the running server.
  await connection();
  const items = getSetupStatus();
  const ready = isCoreConfigured();

  return (
    <>
      <Card className="divide-y divide-border">
        {items.map((item) => (
          <div key={item.key} className="flex items-start justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {item.label} {item.required ? null : <span className="font-normal text-faint">(optional)</span>}
              </p>
              <p className="mt-0.5 text-sm text-muted">{item.purpose}</p>
              <p className="mt-1 font-mono text-xs text-faint">{item.variables.join("  ")}</p>
            </div>
            <Badge tone={item.configured ? "success" : item.required ? "danger" : "neutral"}>
              {item.configured ? "Configured" : "Not set"}
            </Badge>
          </div>
        ))}
      </Card>
      <div className="mt-6 flex items-center gap-3">
        {ready ? (
          <Link href="/login" className={buttonClass("primary")}>
            Continue to sign in
          </Link>
        ) : (
          <p className="text-sm text-muted">
            Add the required values to <code className="font-mono text-xs">.env.local</code>, apply the database
            migrations, then restart the server.
          </p>
        )}
      </div>
    </>
  );
}

export default function SetupPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-14">
      <h1 className="text-xl font-semibold tracking-tight">Finish setting up Job Agent</h1>
      <p className="mt-1.5 mb-6 text-sm text-muted">
        The app needs a few services before it can run. Nothing here shows secret values, only whether each one is
        present. Step-by-step instructions are in <code className="font-mono text-xs">docs/INTEGRATIONS.md</code>.
      </p>
      <Suspense fallback={<PageSkeleton />}>
        <SetupStatus />
      </Suspense>
    </main>
  );
}
