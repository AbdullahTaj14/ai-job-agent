"use client";

import { useState, useSyncExternalStore } from "react";
import { setTimezone } from "@/lib/actions/settings";
import type { JobFilters } from "@/lib/data";
import { DATE_PRESETS } from "@/lib/jobs/dates";
import { countryName } from "@/lib/locations/data";
import { ActionMessage, useAction } from "./client";
import { LocationPicker, type CityChoice } from "./location-picker";
import { Button, Card, Field, Input, Select, buttonClass } from "./ui";

const CHECKS: { name: string; legend: string; options: [string, string][] }[] = [
  { name: "mode", legend: "Work mode", options: [["remote", "Remote"], ["hybrid", "Hybrid"], ["onsite", "On-site"]] },
  { name: "type", legend: "Job type", options: [["full_time", "Full-time"], ["part_time", "Part-time"], ["contract", "Contract"], ["internship", "Internship"]] },
  { name: "level", legend: "Seniority", options: [["intern", "Intern"], ["junior", "Junior"], ["mid", "Mid"], ["senior", "Senior"], ["lead", "Lead"], ["executive", "Director+"]] },
  { name: "method", legend: "How to apply", options: [["email", "By email"], ["form", "Online form"], ["external", "Employer site"], ["unknown", "Not stated"]] },
];

const noSubscription = () => () => {};
const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || null;

/**
 * Posting dates are counted in the saved timezone. When this device is in a
 * different one (the default is UTC), say so and offer to switch: otherwise
 * "Today" starts at midnight somewhere else.
 */
function TimezoneHint({ timeZone }: { timeZone: string }) {
  // The server cannot know the device's zone, so it renders nothing and the browser fills it in after hydration.
  const device = useSyncExternalStore(noSubscription, deviceTimeZone, () => null);
  const save = useAction();
  if (!device || device === timeZone || save.result?.ok) return save.result?.ok ? <ActionMessage result={save.result} /> : null;
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-warning">
      Posting dates are counted in {timeZone}, so &quot;Today&quot; starts at midnight there. This device is on {device}.
      <Button size="sm" disabled={save.pending} onClick={() => save.run(() => setTimezone(device))}>
        Use {device}
      </Button>
      <ActionMessage result={save.result} />
    </p>
  );
}

/**
 * A plain GET form: every filter lives in the URL, so changing the date range
 * (or anything else) re-runs the search with all the other filters intact,
 * and results can be bookmarked or shared.
 */
export function SearchFilters({ filters, action, view, timeZone }: { filters: JobFilters; action: string; view?: string; timeZone: string }) {
  const [countries, setCountries] = useState(filters.countries);
  const [cities, setCities] = useState<CityChoice[]>(filters.cities);
  const [preset, setPreset] = useState(filters.date.preset);
  const [showLocations, setShowLocations] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const selected: Record<string, string[]> = { mode: filters.workModes, type: filters.employmentTypes, level: filters.levels, method: filters.methods };

  const locationSummary =
    countries.length === 0
      ? "Anywhere"
      : `${countries.slice(0, 3).map(countryName).join(", ")}${countries.length > 3 ? ` +${countries.length - 3}` : ""}${cities.length ? ` · ${cities.length} cit${cities.length === 1 ? "y" : "ies"}` : ""}`;

  return (
    <Card className="mb-5 px-4 py-4">
      <form action={action} method="get" className="space-y-4">
        <input type="hidden" name="f" value="1" />
        {view ? <input type="hidden" name="view" value={view} /> : null}
        {countries.map((c) => (
          <input key={c} type="hidden" name="country" value={c} />
        ))}
        {cities.map((c) => (
          <input key={`${c.country}:${c.name}`} type="hidden" name="city" value={`${c.country}:${c.name}`} />
        ))}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr]">
          <Field label="Keywords" htmlFor="q">
            <Input id="q" name="q" type="search" defaultValue={filters.q} placeholder="Title, company or skill" />
          </Field>
          <Field label="Posted" htmlFor="posted">
            <Select id="posted" name="posted" value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)}>
              {DATE_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Minimum match" htmlFor="score">
            <Select id="score" name="score" defaultValue={String(filters.minScore)}>
              {[0, 30, 45, 60, 70, 80].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "Any score" : `${n}+`}
                </option>
              ))}
              {![0, 30, 45, 60, 70, 80].includes(filters.minScore) ? <option value={filters.minScore}>{filters.minScore}+</option> : null}
            </Select>
          </Field>
          <Field label="Sort by" htmlFor="sort">
            <Select id="sort" name="sort" defaultValue={filters.sort}>
              <option value="score">Best match</option>
              <option value="posted">Most recently posted</option>
              <option value="discovered">Newest discovery</option>
              <option value="company">Company</option>
              <option value="location">Location</option>
              <option value="level">Experience level</option>
            </Select>
          </Field>
        </div>

        <TimezoneHint timeZone={timeZone} />

        {preset === "custom" ? (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Posted from" htmlFor="from">
              <Input id="from" name="from" type="date" defaultValue={filters.date.from ?? ""} />
            </Field>
            <Field label="Posted to" htmlFor="to">
              <Input id="to" name="to" type="date" defaultValue={filters.date.to ?? ""} />
            </Field>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" name="unknown" value="1" defaultChecked={filters.date.includeUnknown} className="size-4 accent-[var(--accent)]" />
            Include jobs with unknown posting date
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" name="worldwide" value="1" defaultChecked={filters.remoteWorldwide} className="size-4 accent-[var(--accent)]" />
            Include worldwide remote
          </label>
          <span className="text-muted">
            Location: <span className="text-text">{locationSummary}</span>
          </span>
          <Button size="sm" aria-expanded={showLocations} onClick={() => setShowLocations((s) => !s)}>
            {showLocations ? "Hide locations" : "Change locations"}
          </Button>
          <Button size="sm" aria-expanded={showMore} onClick={() => setShowMore((s) => !s)}>
            {showMore ? "Fewer filters" : "More filters"}
          </Button>
        </div>

        {showLocations ? (
          <div className="rounded-md border border-border p-3">
            <LocationPicker
              countries={countries}
              cities={cities}
              onChange={(c, ci) => {
                setCountries(c);
                setCities(ci);
              }}
            />
          </div>
        ) : null}

        {/* Kept mounted when collapsed so ticked boxes are still submitted. */}
        <div className={showMore ? "grid gap-4 sm:grid-cols-2 lg:grid-cols-5" : "hidden"}>
          {CHECKS.map((group) => (
            <fieldset key={group.name}>
              <legend className="mb-1.5 text-xs font-medium text-muted">{group.legend}</legend>
              <div className="space-y-1">
                {group.options.map(([value, label]) => (
                  <label key={value} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" name={group.name} value={value} defaultChecked={selected[group.name].includes(value)} className="size-4 accent-[var(--accent)]" />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <Field label="Minimum salary" htmlFor="salary" hint="Only where pay is stated.">
            <Input id="salary" name="salary" type="number" min={0} defaultValue={filters.salaryMin ?? ""} />
          </Field>
        </div>

        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary">
            Apply filters
          </Button>
          <a href={view ? `${action}?view=${view}` : action} className={buttonClass("ghost")}>
            Reset to my preferences
          </a>
        </div>
      </form>
    </Card>
  );
}
