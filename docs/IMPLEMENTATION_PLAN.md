# Implementation plan and status

Status key: **Done** = implemented and covered by automated tests or a recorded check. **Built, unverified live** = implemented and tested against mocks or fixtures, but never run against the real service (no credentials were available during development). **Not built** = out of scope so far.

Last full verification: 249 automated tests passing, `tsc`, `eslint` and `next build` clean.

## Starting point (audit)

A fresh `create-next-app` scaffold: Next.js 16.4, React 19.3, Tailwind v4, TypeScript. One empty page. No database, auth, environment files, integrations or tests. No Docker, Supabase CLI or `psql` on the development machine, and no API keys.

## Phase 1: Audit and planning — Done

- [x] Repository audit
- [x] `docs/ARCHITECTURE.md`, `docs/INTEGRATIONS.md`, `docs/SECURITY.md`, this file
- [x] `.env.example`

## Phase 2: Foundation — Done (auth and storage unverified live)

- [x] Schema, RLS, SQL functions and storage migrations (`supabase/migrations/`)
- [x] Migration runner (`npm run db:migrate`)
- [x] Supabase Auth: sign-up, sign-in, sign-out, email confirmation route
- [x] Session verification layer, proxy, setup-status page
- [x] App shell: sidebar, responsive layout, loading and error states
- [x] Resume upload: drag and drop, PDF / DOCX / TXT, byte-level validation, private storage
- [x] Text extraction; scanned PDFs are read by the AI provider as a document
- [x] AI resume analysis with provenance, confidence and evidence per field
- [x] Source verification (invented contact details discarded; declarations never inferred)
- [x] Editable profile review, confirm step, multiple resume versions, default resume
- [x] Settings: targets, sources, Gmail, automation and limits, AI, privacy
- [x] AI providers: Anthropic directly, or OpenRouter (`LLM_PROVIDER`)

Verified: migrations apply and behave correctly on in-process Postgres (PGlite) with a stand-in for Supabase's `auth` and `storage` schemas; real PDF and DOCX extraction.
Verified live on 2026-10-12 against a real Supabase project, using a temporary account that was deleted afterwards: migrations, the sign-up trigger, password sign-in, row-level security (signed-out and cross-user access refused, privileged columns and worker functions refused), resume upload to private storage and signed download, every signed-in page, and account deletion cascading through every table.
Verified live on 2026-10-12 through OpenRouter with free models and a synthetic resume: resume analysis, AI match review (including a posting carrying an injected instruction, which was ignored), email draft and cover letter on `nvidia/nemotron-3-super-120b-a12b:free`, and an email draft on `google/gemma-4-31b-it:free`.
Unverified live: the email-confirmation link; Claude models through either provider (the Anthropic request reached the API but the account had no credits); resume analysis on the Gemma model, which was rate limited by its host on every attempt.

## Phase 3: Discovery — Done (live-checked read-only)

- [x] Source adapter interface and registry
- [x] Adapters: Greenhouse, Lever, Ashby, Adzuna, Jooble, Remotive, Arbeitnow, Himalayas, Jobicy, Remote OK, We Work Remotely, Working Nomads, The Muse, Hacker News hiring thread, company careers page (JSON-LD / embedded board)
- [x] Built-in feeds on by default for every account; saving preferences starts a search
- [x] HTTP client: per-host throttling, robots.txt, size and time limits, private-address blocking
- [x] Normalised job schema; unknown values stay unknown
- [x] Location parsing; country and city multi-select with search and custom cities
- [x] Posting-date filter: presets and custom date range, timezone-aware, unknown dates optional
- [x] Deduplication across sources (URL, normalised key, title similarity) with linked records
- [x] Deterministic matching with explanations, gaps and concerns; AI assessment for top matches
- [x] Relevance feedback that adjusts ranking only
- [x] Job Search and Saved Jobs with filters, sorting, pagination, save / exclude / applied-elsewhere
- [x] Queued discovery runs with real per-source progress, scheduled discovery, source health, closed-listing detection

Verified live (read-only, no credentials needed): Greenhouse, Lever, Ashby, Remotive and Arbeitnow returned and normalised real listings. That run found and fixed four parsing bugs.
Verified live on 2026-10-12: a full discovery run through the worker against real Supabase (Remotive and one Greenhouse board: 107 postings read, 61 stored, 60 matched), and the search page with fifteen filter and sort combinations.
Unverified live: Adzuna and Jooble (need keys); the careers-page adapter against a real company page; the AI review of top matches inside a worker run (the review itself was verified separately).

## Phase 4: Email applications — Built, unverified live

- [x] Classification of email-method jobs from addresses published in the posting only
- [x] Verified vs unverified recipients; unverified need explicit per-email acknowledgement
- [x] AI email generation per job, with an independent check for unsupported claims; a template built from profile facts when no AI is available
- [x] Any job can be added to Email Applications; a recipient the posting did not publish must be entered and acknowledged by the user
- [x] Edit, regenerate, change recipient, choose attachment, exclude
- [x] Google OAuth 2.0 with PKCE; connect, reconnect, disconnect; minimal scopes
- [x] Encrypted token storage and refresh; revoked access detected
- [x] Batches: create, review, approve, start (separate steps), cancel, per-item results
- [x] Queue with server-side limits, backoff, retry limits
- [x] Send state machine: attempt recorded before sending; uncertain results reconciled against Gmail, never blindly retried
- [x] Email History, Gmail links, optional read-only Sent view

Verified: MIME construction, Gmail response classification, and every branch of the send state machine (including "Gmail accepted it but the database write failed") against a mocked Gmail API and an in-memory store.
Unverified live: **no real email has been sent.** The OAuth round trip, a real `messages.send`, and reconciliation against a real Sent folder need Google credentials.

## Phase 5: Form applications — Built, submission unverified live

- [x] Classification of form-method jobs; ATS detection; supported / unsupported / unverified
- [x] Field reading in a real browser (labels, required flags, options, groups, custom dropdowns)
- [x] Field mapping from verified profile and approved answers only
- [x] Answer bank; exact-wording rule for declarations
- [x] Cover-letter generation and editing
- [x] Preflight ("Check form") that never submits
- [x] Fill, upload, multi-step, validation errors, submit, confirmation verification, screenshot evidence
- [x] CAPTCHA, login-wall and closed-listing detection; strict mode
- [x] Batch execution with per-item status; crash recovery by run phase
- [x] "Find how to apply": follows a job board's apply link to the employer's own application page and moves the application from Email to Form Applications (Arbeitnow only; the other boards block or disallow automated access)

Verified: mapping logic; the full run (fill, upload, multi-step, submit, confirm, unconfirmed, validation failure, CAPTCHA, login, closed, robots) against local fixture pages in real Chromium. Field *reading* was also checked read-only on one live Greenhouse and one live Lever form, which found and fixed five bugs.
Unverified live: **no real application has been submitted.** Filling custom dropdowns on live systems, and each system's actual confirmation page, are untested. Expect some forms to end in Needs Attention; that is the designed behaviour when anything is unclear.

## Phase 6: Application tracking — Done

- [x] State machine enforced in SQL and mirrored in TypeScript
- [x] Duplicate prevention by constraint; deliberate re-apply override with warning
- [x] Applied Jobs with evidence, history, manual statuses (interview, offer, hired, rejected, withdrawn), notes
- [x] Unconfirmed results resolved by the user
- [x] Trash: withdrawn applications leave the queues and Applied Jobs; one withdrawn before anything was sent can be restored
- [x] Timezone-aware daily counters; pause, resume, emergency stop
- [x] Dashboard computed from persisted records (all zeros on an empty account)
- [x] Audit log

## Phase 7: Quality and deployment — Done

- [x] 249 automated tests (resume, discovery, matching, AI providers, email, forms, outcomes, database security, applications, queue)
- [x] Security review and `docs/SECURITY.md`
- [x] Typecheck, lint and production build clean
- [x] Deployment notes (in `docs/ARCHITECTURE.md`)
- [x] Diagnostics: `npm run check:source`, `npm run check:form`

## What you need to do before first real use

1. Create a Supabase project and run `npm run db:migrate` (`docs/INTEGRATIONS.md` §1).
2. Set `TOKEN_ENCRYPTION_KEY` and an AI key: `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` (`docs/INTEGRATIONS.md` §3).
3. Run `npm run dev`, sign up, upload your resume, confirm the profile, choose locations. Saving them starts the first search.
4. For email: create Google OAuth credentials, connect Gmail, and **send one application to an address you control first.**
5. For forms: run `npm run check:form` on a target, then submit one real application and watch the result before approving a large batch.

## Not built

- AI providers other than Anthropic and OpenRouter (the interface and registry exist for adding them)
- Embedding-based similarity (semantic matching is done by the AI assessment instead)
- Adapters for Workday, iCIMS, Taleo, LinkedIn or Indeed (these require accounts or prohibit automation; such jobs are shown as "apply manually")
- Follow-up email automation and reply tracking
- Encryption key rotation; multi-worker coordination; end-to-end browser tests of the signed-in UI
