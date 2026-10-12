"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionResult } from "@/lib/actions/settings";
import { Button, cx } from "./ui";

type Variant = "primary" | "secondary" | "ghost" | "danger";

/** Runs a Server Action and reports its real outcome. Shared by every action button. */
export function useAction() {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const run = (action: () => Promise<ActionResult>, onDone?: (result: ActionResult) => void) =>
    startTransition(async () => {
      try {
        const r = await action();
        setResult(r);
        onDone?.(r);
      } catch {
        setResult({ ok: false, error: "The request did not complete. Check your connection and try again." });
      }
    });
  return { pending, result, run, clear: () => setResult(null) };
}

export function ActionMessage({ result, className }: { result: ActionResult | null; className?: string }) {
  if (!result) return <span aria-live="polite" className="sr-only" />;
  const text = result.ok ? result.message : result.error;
  if (!text) return <span aria-live="polite" className="sr-only" />;
  return (
    <span aria-live="polite" role={result.ok ? "status" : "alert"} className={cx("text-xs", result.ok ? "text-success" : "text-danger", className)}>
      {text}
    </span>
  );
}

export function ActionButton({
  action,
  children,
  variant = "secondary",
  size = "md",
  confirm,
  disabled,
  title,
  showMessage = true,
  onDone,
}: {
  action: () => Promise<ActionResult>;
  children: ReactNode;
  variant?: Variant;
  size?: "sm" | "md";
  /** When set, asks before running. Used for irreversible or outward-facing actions. */
  confirm?: string;
  disabled?: boolean;
  title?: string;
  showMessage?: boolean;
  onDone?: (result: ActionResult) => void;
}) {
  const { pending, result, run } = useAction();
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        type="button"
        variant={variant}
        size={size}
        title={title}
        disabled={disabled || pending}
        aria-busy={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          run(action, onDone);
        }}
      >
        {pending ? "Working…" : children}
      </Button>
      {showMessage ? <ActionMessage result={result} /> : null}
    </span>
  );
}

/** Side panel built on the native dialog element: focus trap, Escape and backdrop come for free. */
export function Drawer({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-label={title}
      className={cx(
        "m-0 ml-auto h-dvh max-h-dvh w-full border-l border-border bg-surface p-0 text-text shadow-xl",
        wide ? "max-w-3xl" : "max-w-xl",
      )}
    >
      {open ? (
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3.5">
            <h2 className="truncate text-sm font-semibold">{title}</h2>
            <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close panel">
              Close
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}

/** Re-fetches server data on an interval while something is actually running. */
export function AutoRefresh({ active, intervalMs = 5000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs, router]);
  return null;
}

/** Free-text list editor (roles, keywords). Enter or comma adds an item. */
export function TagInput({
  value,
  onChange,
  placeholder,
  suggestions = [],
  label,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  label: string;
}) {
  const [draft, setDraft] = useState("");
  const add = (raw: string) => {
    const item = raw.trim().replace(/,+$/, "");
    if (item && !value.some((v) => v.toLowerCase() === item.toLowerCase())) onChange([...value, item]);
    setDraft("");
  };
  const unused = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase())).slice(0, 8);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border-strong bg-surface px-2 py-1.5">
        {value.map((item) => (
          <span key={item} className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-xs">
            {item}
            <button type="button" onClick={() => onChange(value.filter((v) => v !== item))} aria-label={`Remove ${item}`} className="text-faint hover:text-danger">
              ×
            </button>
          </span>
        ))}
        <input
          aria-label={label}
          value={draft}
          placeholder={value.length ? "" : placeholder}
          onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setDraft(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draft);
            } else if (e.key === "Backspace" && !draft && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => draft && add(draft)}
          className="min-w-32 flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-faint"
        />
      </div>
      {unused.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {unused.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="rounded border border-dashed border-border-strong px-1.5 py-0.5 text-xs text-muted hover:text-text">
              + {s}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CheckboxGroup<T extends string>({
  options,
  value,
  onChange,
  legend,
}: {
  options: { value: T; label: string }[];
  value: T[];
  onChange: (next: T[]) => void;
  legend: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {options.map((o) => (
          <label key={o.value} className="inline-flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              checked={value.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))}
              className="size-4 accent-[var(--accent)]"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
