import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Keeps the worker running. `npm run worker` (and so `npm run dev`) starts the
 * worker through this script: if the worker dies, it is started again after a
 * short pause, and the reason is written to .worker/crashes.log. Stopping the
 * app (Ctrl+C) stops the worker for good. The worker can be restarted at any
 * time because everything it does is driven by what is stored in the database.
 */
const MAX_RESTARTS_PER_HOUR = 20;
const logFile = path.join(process.cwd(), ".worker", "crashes.log");

let stopping = false;
let child = null;
const restarts = [];

function note(line) {
  console.error(`[supervisor] ${line}`);
  try {
    mkdirSync(path.dirname(logFile), { recursive: true });
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // The log is a convenience; never let it stop the worker.
  }
}

function start() {
  let tail = "";
  child = spawn("npx tsx --conditions=react-server worker/index.ts", { shell: true, stdio: ["inherit", "inherit", "pipe"] });
  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
    tail = (tail + chunk.toString()).slice(-3000);
  });
  child.on("exit", (code, signal) => {
    child = null;
    if (stopping || code === 0) return;
    const now = Date.now();
    while (restarts.length && restarts[0] < now - 3_600_000) restarts.shift();
    note(`worker stopped unexpectedly (${signal ?? `exit code ${code}`}). Last output:\n${tail.trim() || "(none)"}`);
    if (restarts.length >= MAX_RESTARTS_PER_HOUR) {
      note(`worker failed ${MAX_RESTARTS_PER_HOUR} times within an hour; not restarting it again. Fix the problem above, then run npm run dev.`);
      process.exitCode = 1;
      return;
    }
    restarts.push(now);
    const wait = Math.min(30_000, 3000 * restarts.length);
    note(`starting the worker again in ${wait / 1000} seconds`);
    setTimeout(() => !stopping && start(), wait);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    // The worker receives the same signal and finishes what is in flight before it exits.
    stopping = true;
    if (!child) process.exit(0);
  });
}

start();
