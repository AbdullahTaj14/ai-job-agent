"use client";

import { useMemo, useState } from "react";
import { addSource, deleteAccount, removeSource, saveAutomation, saveTargets, setGlobalSource, setSourceActive } from "@/lib/actions/settings";
import type { PreferencesRow, SourceRow } from "@/lib/db/types";
import { DATE_PRESETS, parseDateFilter } from "@/lib/jobs/dates";
import { byCountryName, countryName } from "@/lib/locations/data";
import { ActionButton, ActionMessage, CheckboxGroup, TagInput, useAction } from "./client";
import { LocationPicker, type CityChoice } from "./location-picker";
import { Badge, Button, Field, Input, Select, formatDateTime } from "./ui";

const SENIORITY = [
  { value: "intern", label: "Intern" },
  { value: "junior", label: "Junior" },
  { value: "mid", label: "Mid" },
  { value: "senior", label: "Senior" },
  { value: "lead", label: "Lead / Staff" },
  { value: "executive", label: "Director+" },
] as const;
const WORK_MODES = [
  { value: "remote", label: "Remote" },
  { value: "hybrid", label: "Hybrid" },
  { value: "onsite", label: "On-site" },
] as const;
const EMPLOYMENT = [
  { value: "full_time", label: "Full-time" },
  { value: "part_time", label: "Part-time" },
  { value: "contract", label: "Contract" },
  { value: "internship", label: "Internship" },
] as const;

const Toggle = ({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) => (
  <label className="flex items-start gap-2 text-sm">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
    <span>{children}</span>
  </label>
);

export function TargetsForm({ prefs, suggestedRoles }: { prefs: PreferencesRow; suggestedRoles: string[] }) {
  const savedDate = parseDateFilter(prefs.date_filter);
  const [countries, setCountries] = useState(prefs.target_countries);
  const [cities, setCities] = useState<CityChoice[]>(prefs.target_cities);
  const [roles, setRoles] = useState(prefs.preferred_roles);
  const [excludedRoles, setExcludedRoles] = useState(prefs.excluded_roles);
  const [keywords, setKeywords] = useState(prefs.keywords);
  const [excludedKeywords, setExcludedKeywords] = useState(prefs.excluded_keywords);
  const [seniority, setSeniority] = useState(prefs.seniority as (typeof SENIORITY)[number]["value"][]);
  const [workModes, setWorkModes] = useState(prefs.work_modes as (typeof WORK_MODES)[number]["value"][]);
  const [employment, setEmployment] = useState(prefs.employment_types as (typeof EMPLOYMENT)[number]["value"][]);
  const [remoteOnly, setRemoteOnly] = useState(prefs.remote_only);
  const [worldwide, setWorldwide] = useState(prefs.remote_worldwide);
  const [relocation, setRelocation] = useState(prefs.open_to_relocation);
  const [authorization, setAuthorization] = useState<Record<string, string>>(prefs.work_authorization ?? {});
  const [salaryMin, setSalaryMin] = useState(prefs.salary_min?.toString() ?? "");
  const [currency, setCurrency] = useState(prefs.salary_currency ?? "");
  const [minScore, setMinScore] = useState(prefs.min_match_score);
  const [preset, setPreset] = useState(savedDate.preset);
  const [from, setFrom] = useState(savedDate.from ?? "");
  const [to, setTo] = useState(savedDate.to ?? "");
  const [includeUnknown, setIncludeUnknown] = useState(savedDate.includeUnknown);
  const { pending, result, run } = useAction();

  const submit = () =>
    run(() =>
      saveTargets({
        countries,
        cities,
        preferredRoles: roles,
        excludedRoles,
        keywords,
        excludedKeywords,
        seniority,
        workModes,
        employmentTypes: employment,
        remoteOnly,
        remoteWorldwide: worldwide,
        openToRelocation: relocation,
        workAuthorization: Object.fromEntries(Object.entries(authorization).filter(([c, v]) => countries.includes(c) && v)) as Record<string, "authorized">,
        salaryMin: salaryMin.trim() ? Number(salaryMin) : null,
        salaryCurrency: currency.trim() ? currency.trim().toUpperCase() : null,
        minMatchScore: minScore,
        datePreset: preset,
        dateFrom: preset === "custom" && from ? from : null,
        dateTo: preset === "custom" && to ? to : null,
        includeUnknownDates: includeUnknown,
      }),
    );

  return (
    <div className="space-y-6">
      <LocationPicker
        countries={countries}
        cities={cities}
        onChange={(c, ci) => {
          setCountries(c);
          setCities(ci);
        }}
      />

      <div className="grid gap-2.5 sm:grid-cols-3">
        <Toggle checked={remoteOnly} onChange={setRemoteOnly}>Remote roles only</Toggle>
        <Toggle checked={worldwide} onChange={setWorldwide}>Include remote roles open worldwide</Toggle>
        <Toggle checked={relocation} onChange={setRelocation}>Open to relocation</Toggle>
      </div>

      {countries.length > 0 ? (
        <div>
          <p className="mb-1 text-xs font-medium text-muted">Work authorization</p>
          <p className="mb-2 max-w-2xl text-xs text-faint">
            Optional, and only what you state. Selecting a country never implies you may work there. This is used to flag concerns on job matches; it is not
            used to answer application questions.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {countries
              .slice()
              .sort(byCountryName)
              .map((code) => (
                <label key={code} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate">{countryName(code)}</span>
                  <Select
                    aria-label={`Work authorization for ${countryName(code)}`}
                    className="h-8 w-44"
                    value={authorization[code] ?? ""}
                    onChange={(e) => setAuthorization((a) => ({ ...a, [code]: e.target.value }))}
                  >
                    <option value="">Not stated</option>
                    <option value="authorized">Authorized to work</option>
                    <option value="needs_sponsorship">Would need sponsorship</option>
                    <option value="unsure">Unsure</option>
                  </Select>
                </label>
              ))}
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Roles to search for">
          <TagInput label="Roles to search for" value={roles} onChange={setRoles} placeholder="e.g. Full-Stack Developer" suggestions={suggestedRoles} />
        </Field>
        <Field label="Roles to exclude">
          <TagInput label="Roles to exclude" value={excludedRoles} onChange={setExcludedRoles} placeholder="e.g. Intern, Sales" />
        </Field>
        <Field label="Keywords that should appear">
          <TagInput label="Keywords" value={keywords} onChange={setKeywords} placeholder="e.g. automation, React" />
        </Field>
        <Field label="Keywords to exclude">
          <TagInput label="Excluded keywords" value={excludedKeywords} onChange={setExcludedKeywords} placeholder="e.g. clearance required" />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <CheckboxGroup legend="Seniority (none = any)" options={[...SENIORITY]} value={seniority} onChange={setSeniority} />
        <CheckboxGroup legend="Work mode (none = any)" options={[...WORK_MODES]} value={workModes} onChange={setWorkModes} />
        <CheckboxGroup legend="Job type (none = any)" options={[...EMPLOYMENT]} value={employment} onChange={setEmployment} />
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Minimum salary" htmlFor="smin" hint="Only applied where a posting states pay.">
          <Input id="smin" type="number" min={0} value={salaryMin} onChange={(e) => setSalaryMin(e.target.value)} />
        </Field>
        <Field label="Currency" htmlFor="scur">
          <Input id="scur" maxLength={3} placeholder="AED" value={currency} onChange={(e) => setCurrency(e.target.value)} />
        </Field>
        <Field label={`Minimum match score: ${minScore}`} htmlFor="mscore">
          <input id="mscore" type="range" min={0} max={100} step={5} value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className="mt-2 w-full accent-[var(--accent)]" />
        </Field>
      </div>

      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-muted">Default posting date</legend>
        <div className="flex flex-wrap items-end gap-3">
          <Select aria-label="Posting date" className="w-44" value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)}>
            {DATE_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
          {preset === "custom" ? (
            <>
              <Field label="From" htmlFor="dfrom">
                <Input id="dfrom" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label="To" htmlFor="dto">
                <Input id="dto" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </>
          ) : null}
          <Toggle checked={includeUnknown} onChange={setIncludeUnknown}>Include jobs whose posting date is unknown</Toggle>
        </div>
      </fieldset>

      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={pending} onClick={submit}>
          {pending ? "Saving…" : "Save preferences"}
        </Button>
        <ActionMessage result={result} />
      </div>
    </div>
  );
}

const optionalInt = (s: string): number | null => (s.trim() === "" ? null : Math.max(0, Math.floor(Number(s))));

export function AutomationForm({ prefs, defaultModel }: { prefs: PreferencesRow; defaultModel: string }) {
  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return ["UTC"];
    }
  }, []);
  const [timezone, setTimezone] = useState(prefs.timezone);
  const [emailLimit, setEmailLimit] = useState(prefs.daily_email_limit?.toString() ?? "");
  const [formLimit, setFormLimit] = useState(prefs.daily_form_limit?.toString() ?? "");
  const [combined, setCombined] = useState(prefs.daily_combined_limit?.toString() ?? "");
  const [start, setStart] = useState(prefs.sending_hours_start?.toString() ?? "");
  const [end, setEnd] = useState(prefs.sending_hours_end?.toString() ?? "");
  const [delay, setDelay] = useState(prefs.min_action_delay_seconds);
  const [sessions, setSessions] = useState(prefs.max_browser_sessions);
  const [retries, setRetries] = useState(prefs.max_retry_attempts);
  const [strict, setStrict] = useState(prefs.strict_captcha_mode);
  const [frequency, setFrequency] = useState(prefs.discovery_frequency);
  const [model, setModel] = useState(prefs.llm_model ?? "");
  const [topN, setTopN] = useState(prefs.llm_match_top_n);
  const { pending, result, run } = useAction();
  const hours = Array.from({ length: 24 }, (_, h) => h);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Daily email applications" htmlFor="le" hint="Leave blank for no limit of your own.">
          <Input id="le" type="number" min={0} placeholder="No limit" value={emailLimit} onChange={(e) => setEmailLimit(e.target.value)} />
        </Field>
        <Field label="Daily form applications" htmlFor="lf" hint="Leave blank for no limit of your own.">
          <Input id="lf" type="number" min={0} placeholder="No limit" value={formLimit} onChange={(e) => setFormLimit(e.target.value)} />
        </Field>
        <Field label="Combined daily limit" htmlFor="lc" hint="Applies across both kinds.">
          <Input id="lc" type="number" min={0} placeholder="No limit" value={combined} onChange={(e) => setCombined(e.target.value)} />
        </Field>
      </div>
      <p className="-mt-3 max-w-2xl text-xs text-faint">
        Limits are enforced by the server queue, in your timezone. Leaving a limit blank never bypasses Gmail&apos;s own quotas or the worker&apos;s safety caps.
      </p>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Timezone" htmlFor="tz">
          <div className="flex gap-2">
            <Select id="tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {!zones.includes(timezone) ? <option value={timezone}>{timezone}</option> : null}
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </Select>
            <Button onClick={() => setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone)} title="Use this device's timezone">
              Detect
            </Button>
          </div>
        </Field>
        <Field label="Send only from" htmlFor="hs">
          <Select id="hs" value={start} onChange={(e) => setStart(e.target.value)}>
            <option value="">Any time</option>
            {hours.map((h) => (
              <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
            ))}
          </Select>
        </Field>
        <Field label="Until" htmlFor="he">
          <Select id="he" value={end} onChange={(e) => setEnd(e.target.value)}>
            <option value="">Any time</option>
            {hours.map((h) => (
              <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Minimum delay between actions (seconds)" htmlFor="dl">
          <Input id="dl" type="number" min={5} max={3600} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
        </Field>
        <Field label="Concurrent browser sessions" htmlFor="bs">
          <Select id="bs" value={sessions} onChange={(e) => setSessions(Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </Select>
        </Field>
        <Field label="Attempts before giving up" htmlFor="rt" hint="Only for failures that are safe to retry.">
          <Input id="rt" type="number" min={1} max={10} value={retries} onChange={(e) => setRetries(Number(e.target.value))} />
        </Field>
      </div>

      <Toggle checked={strict} onChange={setStrict}>
        Strict bot-check mode: stop on any form that uses a background bot check, not only when a CAPTCHA challenge is shown. The agent never attempts
        to solve or get around either kind.
      </Toggle>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Scheduled job discovery" htmlFor="df">
          <Select id="df" value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)}>
            <option value="manual">Manual only</option>
            <option value="hourly">Every hour</option>
            <option value="every_6h">Every 6 hours</option>
            <option value="daily">Once a day</option>
          </Select>
        </Field>
        <Field label="AI model" htmlFor="md" hint={`Blank uses the server default (${defaultModel}).`}>
          <Input id="md" value={model} placeholder={defaultModel} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <Field label="AI match reviews per search" htmlFor="tn" hint="Top matches that get an AI explanation. 0 turns it off.">
          <Input id="tn" type="number" min={0} max={100} value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
        </Field>
      </div>

      <div className="flex items-center gap-3">
        <Button
          variant="primary"
          disabled={pending}
          onClick={() =>
            run(() =>
              saveAutomation({
                timezone,
                dailyEmailLimit: optionalInt(emailLimit),
                dailyFormLimit: optionalInt(formLimit),
                dailyCombinedLimit: optionalInt(combined),
                sendingHoursStart: optionalInt(start),
                sendingHoursEnd: optionalInt(end),
                minActionDelaySeconds: delay,
                maxBrowserSessions: sessions,
                maxRetryAttempts: retries,
                strictCaptchaMode: strict,
                discoveryFrequency: frequency,
                llmModel: model.trim(),
                llmMatchTopN: topN,
              }),
            )
          }
        >
          {pending ? "Saving…" : "Save automation settings"}
        </Button>
        <ActionMessage result={result} />
      </div>
    </div>
  );
}

export type GlobalSourceInfo = { provider: string; label: string; unavailable: string | null; description: string };

const HEALTH = { ok: "success", error: "danger", blocked: "warning", not_configured: "warning" } as const;

export function SourcesPanel({ sources, globals }: { sources: SourceRow[]; globals: GlobalSourceInfo[] }) {
  const [input, setInput] = useState("");
  const [hint, setHint] = useState("");
  const [name, setName] = useState("");
  const { pending, result, run } = useAction();
  const company = sources.filter((s) => !globals.some((g) => g.provider === s.provider));

  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 text-xs font-medium text-muted">Job feeds</p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {globals.map((g) => {
            const row = sources.find((s) => s.provider === g.provider);
            const active = Boolean(row?.active);
            return (
              <li key={g.provider} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{g.label}</p>
                  <p className="text-xs text-muted">{g.unavailable ?? g.description}</p>
                  {row?.last_error && active ? <p className="text-xs text-danger">{row.last_error}</p> : null}
                </div>
                <span className="flex items-center gap-2">
                  {row?.last_status && active ? <Badge tone={HEALTH[row.last_status]}>{row.last_status.replace("_", " ")}</Badge> : null}
                  <ActionButton size="sm" variant={active ? "secondary" : "primary"} showMessage={false} disabled={Boolean(g.unavailable) && !active} action={() => setGlobalSource(g.provider, !active)}>
                    {active ? "Turn off" : "Turn on"}
                  </ActionButton>
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div>
        <p className="mb-2 text-xs font-medium text-muted">Company career pages and job boards</p>
        <form
          className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addSource(input, hint || null, name || null),
              (r) => {
                if (r.ok) {
                  setInput("");
                  setName("");
                }
              },
            );
          }}
        >
          <Field label="Careers page URL or board identifier" htmlFor="src">
            <Input id="src" required value={input} onChange={(e) => setInput(e.target.value)} placeholder="https://boards.greenhouse.io/company" />
          </Field>
          <Field label="Board type" htmlFor="srch" hint="Only needed for a bare identifier.">
            <Select id="srch" value={hint} onChange={(e) => setHint(e.target.value)}>
              <option value="">Detect from URL</option>
              <option value="greenhouse">Greenhouse</option>
              <option value="lever">Lever</option>
              <option value="ashby">Ashby</option>
            </Select>
          </Field>
          <Field label="Label (optional)" htmlFor="srcn">
            <Input id="srcn" value={name} onChange={(e) => setName(e.target.value)} placeholder="Company name" />
          </Field>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Adding…" : "Add source"}
          </Button>
        </form>
        <div className="mt-1.5">
          <ActionMessage result={result} />
        </div>
        <p className="mt-2 max-w-2xl text-xs text-faint">
          Greenhouse, Lever and Ashby boards are read through their public job-board APIs. Other career pages are read once per search, only if the
          site&apos;s robots.txt allows it, for structured job data or a link to one of those boards.
        </p>

        {company.length > 0 ? (
          <ul className="mt-3 divide-y divide-border rounded-md border border-border">
            {company.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="truncate">{s.display_name || s.config_key}</span>
                    <Badge>{s.provider.replace("_", " ")}</Badge>
                    {!s.active ? <Badge tone="neutral">Off</Badge> : s.last_status ? <Badge tone={HEALTH[s.last_status]}>{s.last_status.replace("_", " ")}</Badge> : <Badge>Not read yet</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {s.config_key}
                    {s.last_success_at ? ` · last read ${formatDateTime(s.last_success_at)}` : ""}
                    {s.consecutive_failures > 1 ? ` · ${s.consecutive_failures} failures in a row` : ""}
                  </p>
                  {s.last_error && s.active ? <p className="text-xs text-danger">{s.last_error}</p> : null}
                </div>
                <span className="flex items-center gap-1.5">
                  <ActionButton size="sm" variant="ghost" showMessage={false} action={() => setSourceActive(s.id, !s.active)}>
                    {s.active ? "Turn off" : "Turn on"}
                  </ActionButton>
                  <ActionButton size="sm" variant="ghost" showMessage={false} action={() => removeSource(s.id)} confirm="Remove this source? Jobs already found from it are kept.">
                    Remove
                  </ActionButton>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted">No company sources added yet.</p>
        )}
      </div>
    </div>
  );
}

export function DeleteAccount() {
  const [text, setText] = useState("");
  const { pending, result, run } = useAction();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field label='Type DELETE to confirm' htmlFor="del">
        <Input id="del" value={text} onChange={(e) => setText(e.target.value)} className="w-40" autoComplete="off" />
      </Field>
      <Button variant="danger" disabled={pending || text.trim() !== "DELETE"} onClick={() => run(() => deleteAccount(text))}>
        {pending ? "Deleting…" : "Delete my account and data"}
      </Button>
      <ActionMessage result={result} />
    </div>
  );
}
