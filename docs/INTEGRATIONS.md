# Integration setup

Everything below is needed once. `/setup` in the running app shows which pieces are configured (presence only, never values).

Copy `.env.example` to `.env.local` and fill it in as you go.

## 1. Supabase (required)

1. Create a project at <https://supabase.com>.
2. **Project Settings → API keys**: copy the project URL into `NEXT_PUBLIC_SUPABASE_URL`, the publishable (anon) key into `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and the secret (service role) key into `SUPABASE_SECRET_KEY`.
3. **Connect → Session pooler**: copy that connection string into `DATABASE_URL` (include your database password). It looks like `postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`. Prefer it over the "Direct connection" string, whose host (`db.<project-ref>.supabase.co`) is IPv6-only and cannot be reached from many home and office networks.
4. Apply the schema:
   ```
   npm run db:migrate
   ```
   This runs `supabase/migrations/*.sql` once each. It creates the tables, row-level security, SQL functions and the two private storage buckets (`resumes`, `evidence`). If you use the Supabase CLI, `supabase db push` does the same.
5. **Authentication → URL Configuration**: set *Site URL* to your `APP_URL` and add `${APP_URL}/auth/confirm` to *Redirect URLs*.
6. Optional, and only possible on a paid plan or with your own SMTP provider (free projects cannot edit email templates): under **Authentication → Email templates → Confirm signup**, point the link at
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`.
   With the default template, step 5 is enough: the confirmation link signs you in when it is opened in the same browser you signed up in, and otherwise confirms the address and sends you to the sign-in page. For a single-user install you can also turn off "Confirm email" under *Sign In / Providers → Email*.

If you created an account before running the migrations, run `npm run db:migrate` anyway: migration `0005` adds the rows that account is missing.

## 2. Token encryption key (required)

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put the output in `TOKEN_ENCRYPTION_KEY`. The web app and the worker must use the same value. If you lose or change it, reconnect Gmail.

## 3. AI provider (required for resume analysis and drafts)

Two providers are built in. Set one key, and `LLM_PROVIDER` if you set both (without it, Anthropic is used when its key is present, otherwise OpenRouter).

| | Anthropic directly | OpenRouter |
|---|---|---|
| `LLM_PROVIDER` | `anthropic` | `openrouter` |
| Key | `ANTHROPIC_API_KEY` from <https://platform.claude.com> | `OPENROUTER_API_KEY` from <https://openrouter.ai/keys> |
| Default model | `claude-opus-5-5` | `anthropic/claude-opus-5.5` |
| Model names | Anthropic ids | OpenRouter ids, always `vendor/model` (list at <https://openrouter.ai/models>) |

Change the model with `LLM_MODEL`, per task with `LLM_MODEL_RESUME` / `LLM_MODEL_MATCHING` / `LLM_MODEL_EMAIL` / `LLM_MODEL_COVER_LETTER`, or per account in **Settings → Automation and limits**. `LLM_EFFORT` (`low`, `medium`, `high`; `none` turns thinking off) sets how much the model reasons before answering.

Without a key the app still runs: you can upload resumes and browse jobs with rule-based scores, but analysis and AI drafts are unavailable and say so.

### OpenRouter

1. Create an account at <https://openrouter.ai> and create a key under **Keys**. Claude models need credits (**Settings → Credits**); models whose id ends in `:free` do not.
2. In `.env.local`: `OPENROUTER_API_KEY=<the key>`, and `LLM_MODEL=<model id>` if you do not want the default. Add `LLM_PROVIDER=openrouter` only if an Anthropic key is set as well.
3. Restart `npm run dev`.

Things to know:

- **Cheaper models.** Discovery sends the top matches of every search to the model, which is where most of the spend goes. `LLM_MODEL_MATCHING=anthropic/claude-haiku-5.5` cuts that sharply while resume analysis and drafts stay on the default.
- **Who sees your data.** Requests go to OpenRouter, which forwards them to a company hosting the model (for Claude: Anthropic, Amazon Bedrock or Google Vertex). The app asks OpenRouter to use only hosts that do not keep or train on prompts (`data_collection: deny`). If a model has no such host the request fails with "no endpoint"; `OPENROUTER_DATA_COLLECTION=allow` lifts the restriction. OpenRouter's own logging is controlled in your OpenRouter privacy settings.
- **Scanned resumes** are sent as a PDF to the model itself (`engine: native`), never to OpenRouter's separate OCR service. If the model cannot read files, the app says so before sending anything; use a PDF with selectable text, a DOCX or a TXT file instead.
- **Any model works, with different guarantees.** The app looks up what the chosen model supports (OpenRouter's public listing, cached for six hours). Where schema-constrained output is available it is required. Otherwise the schema is given as an instruction, JSON mode is requested if the model has it, and a reply that does not validate is sent back once with what was wrong. Every reply is validated before use either way.
- **Verified live on 2026-10-12** with two free models and a synthetic resume: `nvidia/nemotron-3-super-120b-a12b:free` (schema-constrained) for resume analysis, match review, email draft and cover letter, and `google/gemma-4-31b-it:free` (instruction plus JSON mode) for an email draft. Claude models through OpenRouter have not been called: that path is covered by tests against a mocked API only.

#### Free models

| Model | Needs | Notes |
|---|---|---|
| `google/gemma-4-31b-it:free` | nothing extra | Often rate limited: it failed about seven attempts in eight during testing. Cannot read scanned PDFs. |
| `nvidia/nemotron-3-super-120b-a12b:free` | `OPENROUTER_DATA_COLLECTION=allow` | Its host may keep or train on what you send, which includes your resume. Was reliable during testing. Cannot read scanned PDFs. |

- Free models share a small pool at the host. When it is busy the app reports "This free model is rate limited right now"; trying again a minute later usually works.
- OpenRouter also limits free models per account (20 requests a minute, and 50 a day until the account has bought 10 credits, then 1,000). One job search uses one request per AI match review, 15 by default. Lower **Settings → Automation and limits → AI match reviews per search** to keep requests for resume analysis and drafts.
- Free models are slower (15 to 50 seconds a request in testing) and weaker than Claude. Drafts are still checked against your profile, and anything unsupported is flagged for you to remove.

Adding another provider: implement `LlmProvider` (`lib/llm/types.ts`) and register it in `lib/llm/index.ts`.

## 4. Gmail (required to send application emails)

1. In <https://console.cloud.google.com>, create a project and enable the **Gmail API**.
2. **OAuth consent screen**: user type *External*; add your own Google account under *Test users*. Add scopes:
   - `.../auth/gmail.send` (required)
   - `.../auth/gmail.metadata` (optional, see below)
3. **Credentials → Create credentials → OAuth client ID**, type *Web application*. Authorised redirect URI:
   `${APP_URL}/api/integrations/gmail/callback` (for local use: `http://localhost:3000/api/integrations/gmail/callback`).
4. Put the client id and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. In the app: **Settings → Gmail → Connect**.

### Which permissions are requested, and why

| Scope | When | Used for |
|---|---|---|
| `openid email` | Always | Showing which account is connected |
| `gmail.send` | Always | Sending. Messages appear in your Sent folder. |
| `gmail.metadata` | Only if you choose "Connect with sent-mail verification" | Reading *headers* of sent mail to (a) confirm whether a message went out when Gmail's response was lost, and (b) the optional read-only Sent view. Never message bodies, never the inbox. |

Without `gmail.metadata`, an uncertain send cannot be checked automatically; it is shown under **Applied Jobs → Awaiting confirmation** for you to resolve by hand.

### Things to know

- **Testing mode expires tokens.** While the OAuth consent screen is in *Testing*, Google expires refresh tokens after 7 days. The app detects this and asks you to reconnect. Publishing the app (or using a Google Workspace *Internal* app) removes the limit; `gmail.send` is a sensitive scope and `gmail.metadata` a restricted one, so publishing for other people's accounts requires Google's verification.
- **Quotas.** Gmail limits sends per day (roughly 500 recipients for consumer accounts, 2,000 for Workspace). `GMAIL_DAILY_SEND_CAP` (default 400) is enforced by the queue even if you set no limit of your own.
- **Not verified against live Gmail.** The send path, error classification and reconciliation are covered by tests against a mocked Gmail API. In particular, reconciliation relies on Gmail preserving the `X-Job-Agent-Key` header (or the `Message-ID`) on the sent copy; if it does not, an uncertain send will be reported as "not found" only after scanning Sent, and you will be asked rather than the message being resent. Send one email to yourself first.

## 5. Job sources

Every account starts with the built-in feeds switched on, so a search works as soon as the profile is confirmed: **Himalayas**, **Remote OK**, **We Work Remotely**, **Working Nomads**, **Remotive** and **Jobicy** (remote roles), **The Muse** (a large, mostly US board, read by the job categories your role titles fit; its listings can be months old, so the posting-date filter matters there), **Arbeitnow** (mostly Germany and wider Europe), and the monthly **Hacker News "Who is hiring"** thread (technology roles posted by the employers themselves). They are searched with the role titles from your resume and preferences, plus the first skills your resume leads with (for example React or Shopify), so jobs titled by technology are found too. Turn any of them off in **Settings → Job sources**.

These feeds are almost entirely remote roles. For on-site and hybrid jobs in particular cities, add the free keys for **Adzuna** and **Jooble** below, and the career pages of companies you want (**Greenhouse**, **Lever**, **Ashby** boards or any careers page) in **Settings → Job sources**.

Only jobs from company boards, or postings that publish an application email address, can be applied to by the agent without your input. The Hacker News thread is the built-in source where addresses are common: roughly a quarter of its postings say where to email an application. Jobs from the other feeds link to the employer's site and are marked "Employer site"; you can still add one to Email Applications and enter an address yourself, which you then have to confirm before it can be sent.

Check any source before adding it:

```
npm run check:source -- https://boards.greenhouse.io/<company>
npm run check:source -- himalayas
```

Optional keyed APIs:

| Source | Variables | Get a key | Coverage |
|---|---|---|---|
| Adzuna | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | <https://developer.adzuna.com> | US, CA, GB, DE, NL, FR, CH, ES, PL, IT, BE, AT, IN, SG, AU, NZ, BR, MX, ZA. No GCC coverage. |
| Jooble | `JOOBLE_API_KEY` | <https://jooble.org/api/about> | Broad, including UAE, Saudi Arabia, Qatar, Kuwait, Bahrain, Oman |

Notes on what each source can and cannot give:

- **Posting dates.** Jooble reports only a "last updated" time, so its jobs have an unknown posting date. Greenhouse jobs without `first_published` are also unknown. Unknown is shown as unknown and can be included or excluded with the date filter.
- **How to apply.** Adzuna, Jooble, Remotive and Arbeitnow link to an external page, so those jobs are "Employer site": the agent shows the link but cannot apply for you, unless the posting itself publishes an application email address.
- **Job-board listings have no address to fetch.** In a sample of 22 Arbeitnow listings, every one that was still online led to an application form (Join, Personio, Recruitee, Greenhouse, Ashby, Lever), none to an email address. **Email Applications → Find how to apply** follows the board's apply link (robots rules respected, one request at a time) and moves those applications to Form Applications. Greenhouse, Lever and Ashby forms are supported; Join, Personio and Recruitee are attempted as "unverified" forms and stop for you when anything is unclear. Himalayas refuses automated access and Remotive's robots rules disallow it, so their listings stay "open the posting to apply".
- **GCC coverage** without a Jooble key comes from company boards you add and from postings that list those cities.

## 6. Form automation

Uses Chromium through Playwright:

```
npx playwright install chromium
```

Read what a form asks for, without filling or submitting anything:

```
npm run check:form -- https://job-boards.greenhouse.io/<company>/jobs/<id>
```

What to expect:

- The agent stops, and tells you why, when a form shows a CAPTCHA challenge, requires an account or login, or asks a required question it has no verified answer for. It does not attempt to get around any of these.
- Many application systems run a background, score-based bot check. By default the agent proceeds without any evasion and reports whatever the site does; **Settings → Strict bot-check mode** makes it stop on those forms too.
- Field reading has been checked read-only against live Greenhouse and Lever forms. **No real application has been submitted during development**, so the submit-and-confirm path is verified only against local fixture pages. Review the first few real submissions closely.
