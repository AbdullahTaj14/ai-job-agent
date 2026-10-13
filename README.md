# Job Agent

A personal job-application agent. Upload a resume, confirm the extracted profile, pick where and what to search, then review and approve applications that are sent from your own Gmail or submitted through online forms. Every result is tracked with the evidence for it.

**Upload resume → analyse profile → set preferences → discover jobs → review → send emails / submit forms → verify → track**

## Quick start

```bash
npm install
npx playwright install chromium     # browser used for application forms
cp .env.example .env.local          # then fill it in (docs/INTEGRATIONS.md)
npm run db:migrate                  # applies the schema to your Supabase project
npm run dev                         # web app on :3000 plus the background worker
```

Open <http://localhost:3000>. Until the required services are configured it shows a setup page listing what is missing.

Two processes make up the app, and `npm run dev` starts both. The web app handles the UI and queues work; the **worker** does discovery, sends email and drives forms. Searches and batches stay "queued" if the worker is not running.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Web app and background worker together |
| `npm run worker` | Background worker only. It is restarted automatically if it dies; the reason is written to `.worker/crashes.log` |
| `npm run dev:web` | Web app only |
| `npm run db:migrate` | Apply `supabase/migrations` (needs `DATABASE_URL`) |
| `npm test` | Test suite (uses in-process Postgres and local fixture pages; contacts no external service) |
| `npm run typecheck` / `npm run lint` / `npm run build` | Checks |
| `npm run check:source -- <url or feed>` | Read one job source and summarise what it returns |
| `npm run check:form -- <url>` | Read what an application form asks for, without filling or submitting it |

## Documentation

- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md): setting up Supabase, the AI provider, Gmail and job sources
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it fits together, and deployment
- [docs/SECURITY.md](docs/SECURITY.md): what protects your data, and the known limits
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md): what is built, what has and has not been verified against real services

## What it will not do

- Invent profile details, job listings, recipients or results. Missing information stays missing.
- Send or submit anything without a batch you approved and started.
- Report an application as sent or submitted without confirmation from Gmail or the employer's site.
- Retry an attempt whose outcome is unknown. You decide what happened.
- Answer work-authorization, sponsorship, legal or demographic questions for you.
- Try to get past a CAPTCHA, a login wall or bot protection.

## Before real use

No real email was sent and no real application was submitted while this was built: those paths are tested against a mocked Gmail API and local form pages. Send one email to an address you control and watch one real form submission before approving a large batch. See the status notes in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).
