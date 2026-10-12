# Security

The app handles resumes, contact details, application history and delegated access to a Gmail account. This document states what protects them and where the limits are.

## Authentication and authorization

- **Sign-in**: Supabase Auth (email + password, minimum 10 characters). Sessions are httpOnly cookies managed by `@supabase/ssr`.
- **Every request re-verifies the session** against the auth server (`lib/auth/dal.ts` → `getUser()`), in pages, Server Actions and route handlers. `proxy.ts` only refreshes cookies and redirects optimistically.
- **Row-level security on every table** (`0002_security.sql`). All reads in the web app go through the user's own client, so a bug in application code cannot return another user's rows.
- **Least-privilege writes.** `authenticated` gets column-level grants only for what a person edits (profile, preferences, draft text, flags, answers). It cannot write application status, send state, scores, queue rows or tokens. Those change only through `SECURITY DEFINER` functions that scope by `auth.uid()`.
- **Worker functions** (`claim_batch_item`, `worker_record_outcome`, ...) are granted to `service_role` only.
- The **service-role key** is used by the worker and by three server paths that have already authenticated the caller (Gmail token storage, the Sent view, account deletion). It is never sent to the browser.

Tested in `tests/db/security.test.ts`: RLS enabled everywhere, `anon` has no access, cross-user reads and writes fail, privileged columns and functions are not client-writable, storage is scoped to the owner's folder.

## Secrets and tokens

- Secrets come from environment variables. `.env*` is git-ignored (except `.env.example`). `/setup` shows presence only.
- **Gmail OAuth tokens** are encrypted with AES-256-GCM (`lib/crypto.ts`) before storage, in `integration_secrets`: a table with RLS enabled and no policies, so no user session can read it. Tokens are decrypted only in server/worker memory.
- OAuth uses the authorization-code flow with **PKCE** and a random `state` bound to the signed-in user in an httpOnly cookie. Only `gmail.send` is required; `gmail.metadata` is opt-in. Gmail passwords are never involved.
- Disconnecting revokes the grant at Google and deletes the stored tokens.
- **Logging** goes through `lib/log.ts`, which drops values under sensitive keys (tokens, bodies, resume text) and masks email addresses.

## Files

- Type is decided from file bytes, not the name or declared MIME type; only PDF, DOCX and UTF-8 text up to 8 MB are accepted.
- Stored in a **private** bucket under `<user id>/<random uuid>.<ext>`. The uploaded name is kept as metadata only. Downloads use 60-second signed URLs.
- Submission screenshots go to a second private bucket, writable only by the worker.

## Request safety

- **CSRF**: Server Actions have Next.js's origin check. Every mutating route handler passes through `api()`, which rejects requests whose `Origin` is not the app's. Session cookies are `SameSite=Lax`.
- **Rate limiting**: `check_rate_limit()` in Postgres (shared across instances) on uploads, analysis, AI drafts, discovery, export and the Sent view.
- **Input validation**: Zod on every action and route body; ids are validated as UUIDs.
- **Headers**: `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, HSTS, restrictive `Permissions-Policy`.
- **SSRF**: outbound fetches and form runs refuse private, loopback and link-local addresses and non-http(s) schemes.
- **Email header injection**: recipients must be a single plain address; line breaks are stripped from all header values.
- Open redirects: redirect targets are fixed internal paths, never taken from query strings.

## AI and untrusted content

Job postings, web pages and resumes can contain text written to manipulate a model. Defences, in order:

1. Third-party text is wrapped in `<untrusted_document>` tags it cannot close, and every prompt states that such content is data, not instructions.
2. Model output must match a Zod schema; anything else is rejected.
3. Output is then checked independently: resume facts against the resume text, drafts against the profile (unsupported skills, inflated years, placeholders, unprompted claims about authorization or salary are flagged).
4. **The model has no ability to act.** It returns text and scores. Recipients come from the database; sending and submitting require a batch the user approved and started; limits are enforced in SQL. A successful injection could at worst produce a bad draft, which the user reviews.

## Automation safety

- Nothing is sent or submitted without an approved, explicitly started batch (enforced by constraint and by `start_batch`).
- Pause and emergency stop are checked by the queue before every action. In-flight work finishes and records its real outcome.
- Duplicate applications are prevented by a database constraint; re-applying needs a deliberate, confirmed override.
- Uncertain results are never retried automatically.
- The form runner does not solve or evade CAPTCHAs, logins or bot protection, uses no stealth techniques, and honours `robots.txt` for pages it opens.
- Every state-changing operation writes to `audit_logs` (append-only for users).

## Privacy controls

- **Export**: Settings → Export my data (everything except tokens).
- **Delete**: Settings → Delete account removes storage objects, revokes Gmail, and deletes the auth user, which cascades through every user-owned table.
- The `jobs` catalogue contains only public postings and no user data.
- Data sent to the AI provider: resume text (or the PDF for scans), profile facts, and job descriptions. Nothing else. With OpenRouter this passes through OpenRouter to the company hosting the model; the app restricts routing to hosts that do not retain or train on prompts unless `OPENROUTER_DATA_COLLECTION=allow` is set.

## Known limits

- **Single worker assumed.** Queue claims use `SKIP LOCKED` and are safe with several workers, but stale-run recovery is designed for one.
- **Encryption key rotation** is not implemented (`key_version` exists for it). Changing the key requires reconnecting Gmail.
- **No Content-Security-Policy for scripts.** Framing and form targets are restricted, but a nonce-based script policy is not configured.
- **No MFA** beyond what Supabase Auth offers; enable it in Supabase if needed.
- Multi-user isolation is enforced and tested at the database level, but the product has only been designed and exercised as a single-user tool.
