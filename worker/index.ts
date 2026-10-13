import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { chromium, type Browser } from "playwright";

// Load .env files the same way Next.js does, before anything reads configuration.
loadEnvConfig(process.cwd());

import type { BatchItemRow, DiscoveryRunRow } from "@/lib/db/types";
import { runDiscovery } from "@/lib/discovery/run";
import { env, isCoreConfigured } from "@/lib/env";
import { HttpClient } from "@/lib/jobs/http";
import { getLlm, isLlmConfigured } from "@/lib/llm";
import { log } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";
import { handleEmailItem, reconcilePendingEmails, recoverStaleEmailItems } from "./email";
import { handleFormItem, recoverStaleFormItems } from "./forms";

/**
 * The single long-running process behind the app: job discovery, the email
 * queue, browser form runs, and reconciliation of anything left uncertain.
 * Run exactly one instance (`npm run worker`). Everything it does is driven
 * by database state, so it can be stopped and restarted at any time.
 */
const WORKER_ID = `worker-${randomUUID().slice(0, 8)}`;
const IDLE_MS = 4000;
const STALE_AFTER_MS = 15 * 60_000;
// As many loops as the highest "Concurrent browser sessions" setting; the database enforces each person's own limit.
const FORM_CONCURRENCY = Math.max(1, Math.min(4, Number(process.env.WORKER_FORM_CONCURRENCY ?? "4") || 4));

let stopping = false;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function idle(ms = IDLE_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!stopping && Date.now() < end) await sleep(250);
}

let browserPromise: Promise<Browser> | null = null;
async function getBrowser(): Promise<Browser> {
  if (browserPromise) {
    const existing = await browserPromise.catch(() => null);
    if (existing?.isConnected()) return existing;
  }
  // In a container /dev/shm is tiny, which crashes Chromium on larger pages unless it uses /tmp instead.
  browserPromise = chromium.launch({ headless: process.env.WORKER_HEADLESS !== "false", args: process.platform === "linux" ? ["--disable-dev-shm-usage"] : [] });
  return browserPromise;
}

async function loop(name: string, body: () => Promise<boolean>): Promise<void> {
  while (!stopping) {
    try {
      const didWork = await body();
      if (!didWork) await idle();
    } catch (err) {
      log.error("worker.loop_error", { loop: name, error: err as Error });
      await idle(10_000);
    }
  }
}

async function main(): Promise<void> {
  if (!isCoreConfigured()) {
    console.error(
      "The worker cannot start: set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY (see .env.example).",
    );
    process.exit(1);
  }
  const db = createAdminClient();
  const http = new HttpClient({
    userAgent: `JobAgent/0.1 (personal job-search assistant${env.crawlerContact ? `; ${env.crawlerContact}` : ""})`,
  });
  log.info("worker.started", { id: WORKER_ID, form_concurrency: FORM_CONCURRENCY, llm_configured: isLlmConfigured() });

  const claim = async (type: "email" | "form" | "form_preflight", cap: number | null): Promise<BatchItemRow | null> => {
    const { data, error } = await db.rpc("claim_batch_item", { p_worker: WORKER_ID, p_type: type, p_provider_daily_cap: cap });
    if (error) throw new Error(`claim_batch_item(${type}): ${error.message}`);
    return ((data as BatchItemRow[] | null) ?? [])[0] ?? null;
  };

  const discovery = loop("discovery", async () => {
    const { data, error } = await db.rpc("claim_discovery_run", { p_worker: WORKER_ID });
    if (error) throw new Error(`claim_discovery_run: ${error.message}`);
    const run = ((data as DiscoveryRunRow[] | null) ?? [])[0];
    if (!run) return false;
    let llm = null;
    if (isLlmConfigured()) {
      const { data: prefs } = await db.from("job_preferences").select("llm_provider, llm_model").eq("user_id", run.user_id).maybeSingle();
      try {
        llm = getLlm("matching", { provider: prefs?.llm_provider, model: prefs?.llm_model });
      } catch (err) {
        log.warn("worker.llm_unavailable", { error: err as Error });
      }
    }
    await runDiscovery(run, { db, http, llm });
    return true;
  });

  const email = loop("email", async () => {
    const item = await claim("email", env.gmailDailySendCap);
    if (!item) return false;
    await handleEmailItem(db, item);
    return true;
  });

  const forms = Array.from({ length: FORM_CONCURRENCY }, (_, i) =>
    loop(`forms-${i}`, async () => {
      const submit = await claim("form", env.formsDailyCap);
      if (submit) {
        await handleFormItem({ db, getBrowser, http }, submit, "submit");
        return true;
      }
      const preflight = await claim("form_preflight", null);
      if (preflight) {
        await handleFormItem({ db, getBrowser, http }, preflight, "preflight");
        return true;
      }
      return false;
    }),
  );

  const housekeeping = loop("housekeeping", async () => {
    const { error } = await db.rpc("enqueue_due_discoveries");
    if (error) log.error("worker.schedule_failed", { error: error.message });
    await recoverStaleEmailItems(db, STALE_AFTER_MS);
    await reconcilePendingEmails(db, STALE_AFTER_MS);
    await recoverStaleFormItems(db, STALE_AFTER_MS);
    await idle(60_000);
    return true;
  });

  await Promise.all([discovery, email, ...forms, housekeeping]);
  const browser = await browserPromise?.catch(() => null);
  await browser?.close().catch(() => {});
  log.info("worker.stopped", { id: WORKER_ID });
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    // Finish what is in flight so its real outcome is recorded, but claim nothing new.
    log.info("worker.stopping", { signal });
    stopping = true;
  });
}

// A failed background promise is logged, not fatal: every loop already retries on its own.
process.on("unhandledRejection", (reason) => {
  log.error("worker.unhandled_rejection", { error: reason instanceof Error ? reason : new Error(String(reason)) });
});
// After an uncaught exception the process state cannot be trusted: stop, and let the supervisor start a fresh worker.
process.on("uncaughtException", (err) => {
  log.error("worker.uncaught_exception", { error: err });
  process.exit(1);
});

main().catch((err) => {
  log.error("worker.fatal", { error: err as Error });
  process.exit(1);
});
