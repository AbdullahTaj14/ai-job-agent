"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Notice, cx } from "./ui";

type Step = "idle" | "uploading" | "analyzing" | "done" | "error";

const ACCEPT = ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";

/**
 * Two real requests, shown as two real steps: store the file and extract its
 * text, then run the AI analysis. Each line reflects a response from the
 * server, not a timer.
 */
export function ResumeUploader({ hasConfirmedProfile, onDoneHref }: { hasConfirmedProfile: boolean; onDoneHref?: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>("idle");
  const [dragging, setDragging] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const busy = step === "uploading" || step === "analyzing";

  async function handle(file: File) {
    setError(null);
    setLog([]);
    if (file.size > 8 * 1024 * 1024) {
      setStep("error");
      setError("The file is larger than 8 MB.");
      return;
    }
    try {
      setStep("uploading");
      const body = new FormData();
      body.append("file", file);
      const upload = await fetch("/api/resumes", { method: "POST", body });
      const uploaded = await upload.json();
      if (!upload.ok) throw new Error(uploaded.error ?? "Upload failed.");
      setLog((l) => [
        ...l,
        uploaded.duplicate
          ? "This exact file was uploaded before; using the stored copy."
          : uploaded.needsOcr
            ? "Stored privately. No text layer was found, so the document will be read as a scan."
            : `Stored privately. Extracted ${Number(uploaded.characters).toLocaleString()} characters of text.`,
      ]);

      setStep("analyzing");
      const analysis = await fetch(`/api/resumes/${uploaded.resume.id}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replaceProfile: replace }),
      });
      const analysed = await analysis.json();
      if (!analysis.ok) throw new Error(analysed.error ?? "Analysis failed.");
      setLog((l) => [
        ...l,
        analysed.profileUpdated
          ? `Profile extracted${analysed.reviewFlags ? `, with ${analysed.reviewFlags} item${analysed.reviewFlags === 1 ? "" : "s"} flagged for your review` : ""}.`
          : "Resume analysed and saved as an extra version. Your confirmed profile was left unchanged.",
      ]);
      setStep("done");
      router.refresh();
      if (onDoneHref && analysed.profileUpdated) router.push(onDoneHref);
    } catch (err) {
      setStep("error");
      setError(err instanceof Error ? err.message : "Something went wrong.");
      router.refresh();
    }
  }

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file && !busy) void handle(file);
        }}
        className={cx(
          "rounded-lg border border-dashed px-6 py-9 text-center transition-colors",
          dragging ? "border-accent bg-accent-soft" : "border-border-strong",
        )}
      >
        <p className="text-sm font-medium">Drop your resume here</p>
        <p className="mt-1 text-sm text-muted">PDF, DOCX or TXT, up to 8 MB. Stored privately; only you can read it.</p>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          aria-label="Choose a resume file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void handle(file);
          }}
        />
        <Button variant="primary" className="mt-4" disabled={busy} onClick={() => input.current?.click()}>
          {step === "uploading" ? "Uploading…" : step === "analyzing" ? "Analysing…" : "Choose file"}
        </Button>
      </div>

      {hasConfirmedProfile ? (
        <label className="flex items-start gap-2 text-sm text-muted">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={busy} className="mt-0.5 size-4 accent-[var(--accent)]" />
          <span>Replace my current profile with what this resume says. You will review it again before it is used. Leave unticked to add the file as another resume version only.</span>
        </label>
      ) : null}

      {log.length > 0 || busy ? (
        <ol className="space-y-1 text-sm" aria-live="polite">
          {log.map((line, i) => (
            <li key={i} className="text-muted">
              <span className="text-success">Done.</span> {line}
            </li>
          ))}
          {step === "uploading" ? <li className="text-muted">Uploading and reading the file…</li> : null}
          {step === "analyzing" ? <li className="text-muted">Analysing the resume with AI. This usually takes under a minute…</li> : null}
        </ol>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
