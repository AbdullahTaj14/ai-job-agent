"use client";

import { Button, Notice } from "@/components/ui";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="max-w-xl space-y-4">
      <Notice tone="danger" title="This page could not be loaded">
        {/* Server errors arrive without details in production; show only what is safe. */}
        {error.digest
          ? "Something went wrong on the server. If this keeps happening, check that the database migrations are applied and the worker is running."
          : error.message}
      </Notice>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
