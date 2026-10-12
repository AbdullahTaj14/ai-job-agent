"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteAnswer, deleteResume, saveAnswer, setDefaultResume } from "@/lib/actions/settings";
import type { AnswerRow, ResumeRow } from "@/lib/db/types";
import { ActionButton, ActionMessage, useAction } from "./client";
import { Badge, Button, Card, Field, Input, Select, Textarea, buttonClass, formatDate } from "./ui";

const STATUS: Record<ResumeRow["extraction_status"], { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info" }> = {
  uploaded: { label: "Uploaded", tone: "neutral" },
  extracted: { label: "Text extracted", tone: "info" },
  needs_ocr: { label: "Scan: needs AI reading", tone: "warning" },
  analyzing: { label: "Analysing", tone: "info" },
  analyzed: { label: "Analysed", tone: "success" },
  failed: { label: "Analysis failed", tone: "danger" },
};

export function ResumeList({ resumes }: { resumes: ResumeRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ id: string; text: string; ok: boolean } | null>(null);

  async function analyse(id: string, replaceProfile: boolean) {
    if (replaceProfile && !window.confirm("Replace your current profile with this resume's details? You will need to review and confirm it again.")) return;
    setBusy(id);
    setMessage(null);
    try {
      const res = await fetch(`/api/resumes/${id}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replaceProfile }),
      });
      const data = await res.json();
      setMessage({ id, ok: res.ok, text: res.ok ? (data.profileUpdated ? "Profile updated from this resume. Review it below." : "Analysed.") : (data.error ?? "Analysis failed.") });
    } catch {
      setMessage({ id, ok: false, text: "The request did not complete." });
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  if (resumes.length === 0) return <p className="text-sm text-muted">No resume uploaded yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {resumes.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <span className="truncate">{r.original_filename}</span>
              {r.is_default ? <Badge tone="info">Default</Badge> : null}
              <Badge tone={STATUS[r.extraction_status].tone}>{STATUS[r.extraction_status].label}</Badge>
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Uploaded {formatDate(r.created_at)} · {(r.size_bytes / 1024).toFixed(0)} KB
              {r.extraction_method === "llm_document" ? " · read as a scanned document" : ""}
            </p>
            {r.extraction_error ? <p className="mt-0.5 text-xs text-danger">{r.extraction_error}</p> : null}
            {message?.id === r.id ? <p className={`mt-0.5 text-xs ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <a href={`/api/resumes/${r.id}/download`} className={buttonClass("ghost", "sm")}>
              Download
            </a>
            <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => analyse(r.id, true)}>
              {busy === r.id ? "Analysing…" : "Use for profile"}
            </Button>
            {!r.is_default ? (
              <ActionButton size="sm" variant="ghost" showMessage={false} action={() => setDefaultResume(r.id)}>
                Make default
              </ActionButton>
            ) : null}
            <ActionButton size="sm" variant="ghost" action={() => deleteResume(r.id)} confirm={`Delete "${r.original_filename}"? The file is removed permanently.`}>
              Delete
            </ActionButton>
          </div>
        </li>
      ))}
    </ul>
  );
}

const GENERAL_KEYS: [string, string][] = [
  ["", "This exact question only"],
  ["salary", "Any salary expectation question"],
  ["notice_period", "Any notice period question"],
  ["availability", "Any availability / start date question"],
  ["relocation", "Any relocation question"],
  ["referral_source", "Any \"how did you hear about us\" question"],
  ["address", "Any street address field"],
  ["postal_code", "Any postal code field"],
];

/**
 * Answers the user has explicitly approved for recurring form questions.
 * The form filler uses these and the confirmed profile, and nothing else.
 */
export function AnswerBank({ answers, prefillQuestion }: { answers: AnswerRow[]; prefillQuestion?: string }) {
  const [question, setQuestion] = useState(prefillQuestion ?? "");
  const [generalKey, setGeneralKey] = useState("");
  const [answer, setAnswer] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const { pending, result, run } = useAction();

  return (
    <Card className="px-4 py-4">
      <h2 className="text-sm font-semibold">Approved answers</h2>
      <p className="mt-0.5 mb-4 max-w-2xl text-xs text-muted">
        Used to fill application forms. Questions about work authorization, sponsorship, legal declarations and demographics are only ever answered from
        here, and only for the exact wording you approved. Unanswered required questions pause the application for you.
      </p>

      {answers.length > 0 ? (
        <ul className="mb-5 divide-y divide-border border-y border-border">
          {answers.map((a) => (
            <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {a.question_text ?? a.question_key} {a.sensitive ? <Badge tone="warning">Sensitive</Badge> : null}
                </p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-muted">{a.answer}</p>
              </div>
              <ActionButton size="sm" variant="ghost" showMessage={false} action={() => deleteAnswer(a.id)} confirm="Delete this approved answer?">
                Delete
              </ActionButton>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            () => saveAnswer({ question, generalKey: generalKey as "", answer, sensitive }),
            (r) => {
              if (r.ok) {
                setQuestion("");
                setAnswer("");
                setSensitive(false);
                setGeneralKey("");
              }
            },
          );
        }}
      >
        <Field label="Question, as written on the form" htmlFor="aq">
          <Input id="aq" required value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Are you legally authorized to work in the UAE?" />
        </Field>
        <Field label="Applies to" htmlFor="ak">
          <Select id="ak" value={generalKey} onChange={(e) => setGeneralKey(e.target.value)}>
            {GENERAL_KEYS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Your answer" htmlFor="aa" hint="For yes/no and multiple-choice questions, write the option exactly (for example: Yes).">
            <Textarea id="aa" required rows={2} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} className="size-4 accent-[var(--accent)]" />
          Sensitive (keep the value out of run history)
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : "Approve answer"}
          </Button>
          <ActionMessage result={result} />
        </div>
      </form>
    </Card>
  );
}
