import type { Browser, Page } from "playwright";
import { assertPublicHttpUrl } from "@/lib/jobs/http";
import { mapFields, readiness, summariseMapping, type FormField, type FormFieldType, type MappedField, type MappingInput } from "./fields";
import { DETECT_SCRIPT, EXTRACT_SCRIPT, type ExtractedForm, type PageSignals } from "./page-scripts";

export type FormRunStatus =
  | "preflight_ready"
  | "preflight_blocked"
  | "submitted"
  | "unconfirmed"
  | "needs_attention"
  | "failed";

export type FormRunPhase = "started" | "filling" | "submit_clicked" | "verifying" | "done";

export type FormRunResult = {
  status: FormRunStatus;
  /** Whether the submit button was clicked. Decides if a retry could duplicate an application. */
  submitClicked: boolean;
  mapping: ReturnType<typeof summariseMapping>;
  missing: ReturnType<typeof readiness>["blocking"];
  blockers: string[];
  validationErrors: string[];
  evidence: { finalUrl?: string; confirmationText?: string; reference?: string | null; pageTitle?: string };
  screenshot?: Buffer;
  /** Reliable sign that the listing is gone, so the job can be marked closed. */
  listingClosed: boolean;
  steps: number;
};

export type FormRunInput = MappingInput & {
  url: string;
  mode: "preflight" | "submit";
  /** Local path of the resume file to upload. */
  resumePath: string | null;
  /** Treat even invisible, score-based bot checks as a reason to stop. */
  strictCaptcha: boolean;
  maxSteps?: number;
  /** Tests serve fixtures from localhost. */
  allowPrivateHosts?: boolean;
};

export type FormRunDeps = {
  browser: Browser;
  /** Called before each phase change, and awaited: "submit_clicked" is durable before the click happens. */
  onPhase?: (phase: FormRunPhase) => Promise<void>;
  robotsAllowed?: (url: string) => Promise<boolean>;
  navigationTimeoutMs?: number;
  settleMs?: number;
  /** How long to wait for the site to confirm (or reject) after submit is pressed. */
  verifyTimeoutMs?: number;
};

const SUBMIT = /^(submit( my)?( application)?|apply( now)?|send( my)? application|complete application|finish( application)?|submit & apply)$/i;
const NEXT = /^(next( step)?|continue|save (and|&) continue|proceed|next page)$/i;
const OPEN_FORM = /^(apply( now| for this (job|position|role))?|i'?m interested|start application|apply with (resume|cv))$/i;

const TYPES: FormFieldType[] = ["text", "email", "tel", "url", "number", "date", "textarea", "select", "radio", "checkbox", "combobox", "file"];
const toField = (f: ExtractedForm["fields"][number]): FormField => ({
  id: f.id,
  label: f.label,
  type: TYPES.includes(f.type as FormFieldType) ? (f.type as FormFieldType) : "text",
  required: f.required,
  name: f.name,
  options: f.options,
  accept: f.accept,
});

const pickAction = (actions: ExtractedForm["actions"], pattern: RegExp) =>
  actions.find((a) => pattern.test(a.text.replace(/[→»>]+$/g, "").trim()));

async function fill(page: Page, mapped: MappedField, resumePath: string | null): Promise<void> {
  const { field } = mapped;
  const target = page.locator(`[data-ja-field="${field.id}"]`).first();
  switch (field.type) {
    case "file":
      if (resumePath) await target.setInputFiles(resumePath);
      return;
    case "select":
      await target.selectOption(mapped.value ?? "");
      return;
    case "radio":
    case "checkbox": {
      const option = page.locator(`[data-ja-field="${mapped.value}"]`).first();
      await option.check({ force: true });
      return;
    }
    case "combobox": {
      // Type the answer and accept the first suggestion that contains it.
      await target.click();
      await target.fill(mapped.value ?? "");
      const option = page.getByRole("option").filter({ hasText: mapped.value ?? "" }).first();
      await option.waitFor({ state: "visible", timeout: 4000 });
      await option.click();
      return;
    }
    default:
      await target.fill(mapped.value ?? "");
  }
}

/**
 * Drives one application form in a real browser.
 *
 * What it will not do: work around a CAPTCHA, a login wall or bot protection;
 * fill a question it has no verified answer for; or report a submission as
 * successful because the button was clicked. Each of those ends the run in a
 * state a person can act on.
 */
export async function runForm(input: FormRunInput, deps: FormRunDeps): Promise<FormRunResult> {
  const result: FormRunResult = {
    status: "failed",
    submitClicked: false,
    mapping: [],
    missing: [],
    blockers: [],
    validationErrors: [],
    evidence: {},
    listingClosed: false,
    steps: 0,
  };
  const phase = async (p: FormRunPhase) => deps.onPhase?.(p);
  const settle = deps.settleMs ?? 1200;
  const stop = (status: FormRunStatus, blocker?: string): FormRunResult => {
    result.status = status;
    if (blocker) result.blockers.push(blocker);
    return result;
  };

  try {
    const url = input.allowPrivateHosts ? new URL(input.url) : assertPublicHttpUrl(input.url);
    if (!input.allowPrivateHosts && url.protocol !== "https:") {
      return stop("needs_attention", "The application link is not a secure (https) address.");
    }
  } catch {
    return stop("needs_attention", "The application link is not a valid, public web address.");
  }
  if (deps.robotsAllowed && !(await deps.robotsAllowed(input.url))) {
    return stop("needs_attention", "This site's robots.txt does not allow automated access to the application page. Apply manually using the link.");
  }

  const context = await deps.browser.newContext({ acceptDownloads: false });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  // Never let a page's dialogs block or steer the run.
  page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));

  const signals = async (): Promise<PageSignals> => (await page.evaluate(DETECT_SCRIPT)) as PageSignals;
  const extract = async (): Promise<ExtractedForm> => (await page.evaluate(EXTRACT_SCRIPT)) as ExtractedForm;
  const blockedBy = (s: PageSignals): string | null => {
    if (s.captcha === "challenge") return "The site is showing a CAPTCHA or bot check. The agent does not attempt to get past these. Apply manually using the link.";
    if (s.captcha === "invisible" && input.strictCaptcha) return "The form uses a background bot check and strict mode is on. Apply manually using the link.";
    if (s.loginWall) return "The site requires signing in or creating an account before applying. Apply manually using the link.";
    return null;
  };

  try {
    await phase("started");
    const response = await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: deps.navigationTimeoutMs ?? 45_000 });
    await page.waitForTimeout(settle);
    const status = response?.status() ?? 0;
    if (status === 404 || status === 410) {
      result.listingClosed = true;
      return stop("needs_attention", "The application page no longer exists. The listing appears to be closed.");
    }
    if (status === 401 || status === 403 || status === 429) {
      return stop("needs_attention", `The site refused automated access (${status}). Apply manually using the link.`);
    }
    if (status >= 500) return stop("failed", `The site returned an error (${status}).`);

    let state = await signals();
    if (state.closed) {
      result.listingClosed = true;
      return stop("needs_attention", "The listing says it is closed or no longer accepting applications.");
    }
    let blocker = blockedBy(state);
    if (blocker) return stop("needs_attention", blocker);

    let form = await extract();
    // A job page that shows the form only after "Apply" is pressed.
    if (form.fields.filter((f) => f.type !== "file").length < 2) {
      const open = pickAction(form.actions, OPEN_FORM);
      const link = page.getByRole("link", { name: OPEN_FORM }).first();
      if (open) await page.locator(`[data-ja-action="${open.id}"]`).first().click();
      else if (await link.isVisible().catch(() => false)) await link.click();
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(settle);
      state = await signals();
      blocker = blockedBy(state);
      if (blocker) return stop("needs_attention", blocker);
      form = await extract();
    }
    if (form.fields.length === 0) {
      return stop("needs_attention", "No application form was found on the page. It may use a format the agent does not support.");
    }

    const maxSteps = input.maxSteps ?? 6;
    for (let step = 1; step <= maxSteps; step++) {
      result.steps = step;
      const mapped = mapFields(form.fields.map(toField), input);
      result.mapping.push(...summariseMapping(mapped));
      const ready = readiness(mapped);
      result.missing.push(...ready.blocking);

      const submit = pickAction(form.actions, SUBMIT) ?? (pickAction(form.actions, NEXT) ? undefined : form.actions.find((a) => a.submitType));
      const next = submit ? undefined : pickAction(form.actions, NEXT);

      if (input.mode === "preflight") {
        if (next) result.blockers.push("This is a multi-step form. Later steps are only seen during submission and may ask further questions.");
        if (!submit && !next) result.blockers.push("No submit button was recognised on the form.");
        return stop(ready.ready && (submit || next) ? "preflight_ready" : "preflight_blocked");
      }

      if (!ready.ready) {
        return stop("needs_attention", `${ready.blocking.length} required question${ready.blocking.length === 1 ? " has" : "s have"} no verified answer. Nothing was submitted.`);
      }
      if (!submit && !next) return stop("needs_attention", "No submit button was recognised on the form. Nothing was submitted.");

      await phase("filling");
      for (const m of mapped) {
        if (m.status !== "filled") continue;
        try {
          await fill(page, m, input.resumePath);
        } catch {
          return stop("needs_attention", `Could not fill "${m.field.label || m.kind}". Nothing was submitted.`);
        }
      }
      await page.waitForTimeout(400);

      if (next) {
        const before = page.url();
        await page.locator(`[data-ja-action="${next.id}"]`).first().click();
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        await page.waitForTimeout(settle);
        state = await signals();
        blocker = blockedBy(state);
        if (blocker) return stop("needs_attention", `${blocker} Nothing was submitted.`);
        const after = await extract();
        const sameStep = page.url() === before && JSON.stringify(after.fields.map((f) => f.label)) === JSON.stringify(form.fields.map((f) => f.label));
        if (sameStep) {
          result.validationErrors = state.errors;
          return stop("needs_attention", "The form did not advance to the next step. It may have rejected one of the answers. Nothing was submitted.");
        }
        form = after;
        continue;
      }

      // Last look before the irreversible click.
      state = await signals();
      blocker = blockedBy(state);
      if (blocker) return stop("needs_attention", `${blocker} Nothing was submitted.`);

      await phase("submit_clicked");
      result.submitClicked = true;
      const urlBefore = page.url();
      await page.locator(`[data-ja-action="${submit!.id}"]`).first().click();

      await phase("verifying");
      // Wait for the page to tell us what happened; do not assume.
      const deadline = Date.now() + (deps.verifyTimeoutMs ?? 30_000);
      let final = await signals().catch(() => state);
      while (Date.now() < deadline) {
        await page.waitForTimeout(Math.min(1000, settle));
        final = await signals().catch(() => final);
        if (final.confirmed || final.captcha === "challenge" || final.errors.length > 0) break;
        if (final.url !== urlBefore && /thank|confirm|success|submitted|complete/i.test(final.url)) break;
      }
      result.evidence = { finalUrl: final.url, pageTitle: final.title };
      result.screenshot = await page.screenshot({ fullPage: false, type: "png" }).catch(() => undefined);

      if (final.confirmed) {
        result.evidence.confirmationText = final.confirmationText;
        result.evidence.reference = final.reference;
        return stop("submitted");
      }
      if (final.captcha === "challenge") {
        return stop("needs_attention", "The site asked for a CAPTCHA after submit was pressed, so the application was not accepted. Apply manually using the link.");
      }
      const stillOnForm = final.url === urlBefore && (await extract().catch(() => ({ fields: [] as unknown[] }))).fields.length >= form.fields.length;
      if (stillOnForm && (final.errors.length > 0 || final.invalidCount > 0)) {
        // The form is still showing with errors: it was rejected, not submitted.
        result.validationErrors = final.errors.length ? final.errors : ["The form reported invalid fields."];
        result.submitClicked = false;
        return stop("failed", "The form rejected the submission. See the validation messages.");
      }
      // Clicked, but the page never said "received". This must not be reported as submitted.
      return stop("unconfirmed", "Submit was pressed but the site showed no confirmation.");
    }
    return stop("needs_attention", "The form has more steps than the agent is allowed to work through. Nothing was submitted.");
  } catch (err) {
    const message = err instanceof Error ? err.message.split("\n")[0].slice(0, 200) : "Unknown browser error";
    if (result.submitClicked) return stop("unconfirmed", `The browser failed after submit was pressed (${message}).`);
    return stop("failed", `The browser could not complete the form (${message}). Nothing was submitted.`);
  } finally {
    await phase("done").catch(() => {});
    await context.close().catch(() => {});
  }
}
