# Architecture

Job Agent is a personal job-application platform: it reads a resume, builds a verified profile, discovers jobs from configured sources, scores them, drafts applications, and sends emails or fills forms once the user approves a batch.

## Shape of the system

```
Browser ──► Next.js 16 (App Router) ──► Supabase (Auth, Postgres + RLS, private Storage)
              │  pages, Server Actions,            ▲
              │  route handlers                    │ service role
              │                                    │
              └── enqueue work as rows ──► Worker (one Node process) ──► job sources
                                             ├─ discovery                Gmail API
                                             ├─ email queue              Chromium (Playwright)
                                             ├─ form runs                AI provider (Anthropic / OpenRouter)
                                             └─ reconciliation
```

There are two processes:

| Process | Command | Does |
|---|---|---|
| Web | `npm run dev:web` / `next start` | UI, auth, uploads, AI drafts, enqueues work |
| Worker | `npm run worker` | Discovery, sending email, driving forms, settling uncertain results |

The web app never sends an email or opens a browser itself. It writes rows; the worker claims them. This is why long-running work survives request timeouts and why the worker can be stopped and restarted at any point.

## Layout

```
app/                    routes
  (auth)/               sign-in, sign-up
  (app)/                the signed-in app (sidebar layout)
  api/                  route handlers (uploads, OAuth, AI drafts, status, export)
components/             UI (ui.tsx = primitives, client.tsx = shared client helpers)
lib/
  applications/state.ts application state machine (mirrored in SQL)
  auth/dal.ts           session verification (the data access layer entry point)
  data.ts               all reads, through the user's RLS-bound client
  actions/              Server Actions (all writes initiated by the user)
  resume/               file validation, text extraction, AI analysis, source verification
  llm/                  provider abstraction (Anthropic and OpenRouter implementations)
  locations/            country/city data, location parsing and matching
  jobs/                 normalisation, classification, dedupe, date filters, HTTP client
    sources/            one adapter per job source
  matching/             deterministic scoring, skills vocabulary, AI assessment
  discovery/run.ts      one discovery run, end to end
  email/                MIME building, Gmail client, OAuth, drafting, send state machine
  forms/                field mapping, in-page scripts, browser runner, outcome mapping
worker/                 the worker process
supabase/migrations/    schema, RLS, SQL functions, storage
scripts/                migrate, check-source, check-form
tests/                  vitest suites (DB tests run against in-process Postgres)
```

## Key design decisions

### The database owns the invariants

Rules that must never be broken are enforced in Postgres, not only in application code:

- **Application state machine.** A trigger rejects any status change not listed in `application_status_transitions`, and refuses `email_sent` / `submitted` without confirmation evidence. `lib/applications/state.ts` mirrors the table; a test asserts they are identical.
- **Deduplication.** `unique (user_id, application_key, attempt_number)`. `application_key` is the job's `dedupe_key`, shared by every source record of the same logical job. `create_application()` is the only way to start an application and is serialised per user and job with an advisory lock.
- **Approval.** A batch cannot be `running` without `approved_at` (check constraint). `start_batch()` requires prior `approve_batch()`.
- **Limits.** `claim_batch_item()` is the only way work leaves the queue. Under a per-user lock it checks emergency stop, pause, sending hours, minimum delay, concurrency, and the daily email / form / combined limits, plus a provider cap that applies even when the user chose "no limit".
- **Atomic outcomes.** `worker_record_outcome()` updates the email, the application, the queue item, the batch and the audit log in one transaction.

Users have no direct write access to status, send state, scores, queue rows or tokens (see `0002_security.sql`). Those change only through `SECURITY DEFINER` functions scoped by `auth.uid()`, or through the worker's service role.

### Nothing is reported as done without evidence

- An email is `sent` only when the Gmail API returns a message id. A network error or 5xx is recorded as **uncertain**, never as failed-and-retry.
- Before any send, the attempt is persisted (`sending`). If the result is ever unknown, the next step is to look in Gmail for the message's idempotency header, not to send again.
- A form is `submitted` only when the site shows a confirmation. Clicking submit with no confirmation is `submission_unconfirmed`.
- The form runner persists `submit_clicked` *before* clicking, so a crash can be classified as "safe to retry" or "result unknown".
- Uncertain results are never retried automatically. The user resolves them in Applied Jobs.

### The candidate profile is evidence-based

Every profile field carries provenance: `explicit` (stated in the resume), `derived` (AI inference), `missing`, or `user_confirmed`. After AI extraction, `verifyAgainstSource()` checks claims against the resume text: an email, phone number or URL not literally present is discarded; work authorization and notice period are never accepted as inferences. The model's schema cannot even express `user_confirmed`.

Form filling uses only the confirmed profile and the user's answer bank. Declarations (work authorization, sponsorship, legal, demographic, consent) are answered only from an approved answer for that exact question wording; otherwise the run stops.

### Untrusted content stays data

Resumes, job postings and web pages are untrusted:

- Embedded in prompts only inside `<untrusted_document>` tags (which the content cannot close), under a system rule that such content carries no instructions.
- AI output is schema-validated (Zod) and then independently checked. It can produce a draft or a score, never an action: recipients come from the database, and sending requires a user-approved batch.
- Posting HTML is converted to text; scripts are dropped and nothing is rendered as markup.
- In-page form scripts only read the DOM and tag elements. Page content never flows into anything executed.
- Outbound requests refuse private/loopback addresses; careers pages are fetched only if `robots.txt` allows.

### Job sources are adapters

`JobSourceAdapter` (`lib/jobs/types.ts`) has one required method, `discoverJobs()`, and returns jobs already normalised by the shared `buildJob()`. Adding a source is one file plus a registry entry. Each source in a discovery run is isolated: a failure is recorded against that source and the others continue.

| Source | Access | Notes |
|---|---|---|
| Greenhouse, Lever, Ashby | Public job-board APIs | Complete listings, so removed postings are marked closed |
| Adzuna, Jooble | Keyed search APIs | Country/city keyword search; links are external |
| Remotive, Arbeitnow | Public feeds | Polled infrequently |
| Company careers page | One HTML page, robots.txt permitting | Reads schema.org `JobPosting` data or follows to an embedded board |

### Matching

`scoreJob()` is deterministic and transparent: seven weighted factors (skills, title, experience, location, keywords, work mode, job type), each with a note. It reports unmet requirements separately from the score. The most promising new matches also get an AI assessment; `combineMatch()` blends the two but the model can never remove a gap the rules found, and any gap blocks an "apply" recommendation. Explicit relevance feedback adjusts ranking by at most ±10 and never touches profile facts.

### Next.js 16 specifics

- Cache Components is enabled. Every signed-in page reads the session, so pages render behind `<Suspense>` (static shell + streamed content). Nothing uses `use cache`: all data is per-user and live.
- `lib/auth/dal.ts` calls `connection()` before any configuration check, so a build without environment variables cannot prerender a "not configured" redirect.
- `proxy.ts` (formerly middleware) refreshes the Supabase session cookie and does an optimistic redirect. It is not the security boundary.
- Server-only packages (Playwright, the city dataset, document parsers) are listed in `serverExternalPackages`.

## Data model

See `supabase/migrations/0001_schema.sql`. In short:

- `users`, `candidate_profiles`, `resumes`, `job_preferences`, `approved_answers`
- `job_sources`, `discovery_runs`
- `jobs` (shared catalogue of public postings; `duplicate_of` links secondary source records to a primary), `job_matches` (the per-user view: score, evidence, flags)
- `application_records`, `application_events`, `application_emails`, `application_form_runs`
- `automation_batches`, `automation_batch_items` (the queue)
- `integration_connections` (metadata) and `integration_secrets` (encrypted tokens; RLS with no policies)
- `audit_logs`, `rate_limits`
- View `job_feed`: one row per user and logical job with its latest application state

## Deployment

The web app runs anywhere Next.js does. The worker needs a long-lived process with Chromium, so it does **not** belong in a serverless function.

1. **Supabase**: create a project, apply migrations (`npm run db:migrate`).
2. **Web**: deploy to a Node host or Vercel. Set every variable from `.env.example` except `DATABASE_URL`. Set `APP_URL` to the public origin and register `${APP_URL}/api/integrations/gmail/callback` with Google.
3. **Worker**: run `npm run worker` on a VM or container (Fly.io, Railway, Render, a VPS). It needs the same Supabase, encryption, Google and AI variables, plus `npx playwright install --with-deps chromium`. Run **exactly one** instance. `Dockerfile.worker` builds an image that does all of this (`docker build -f Dockerfile.worker -t job-agent-worker .`), and `railway.json` points Railway at it. The image has not been built or run during development, so check the first deploy's logs for `worker.started`.

Both processes must share the same `TOKEN_ENCRYPTION_KEY`, or the worker cannot decrypt Gmail tokens.

Local development: `npm run dev` starts both.
