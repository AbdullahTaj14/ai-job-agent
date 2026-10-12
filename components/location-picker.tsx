"use client";

import { useEffect, useMemo, useState } from "react";
import { COUNTRIES, REGIONS, byCountryName, countryName, hubsForCountry } from "@/lib/locations/data";
import { Button, Input, cx } from "./ui";

export type CityChoice = { name: string; country: string; custom?: boolean };

function CitySearch({ country, selected, onAdd }: { country: string; selected: string[]; onAdd: (name: string, custom: boolean) => void }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const q = query.trim();
  // With nothing typed, the well-known cities are the suggestions; no request needed.
  const results = q ? (found ?? hubsForCountry(country)) : hubsForCountry(country);

  useEffect(() => {
    if (!q) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/locations/cities?country=${country}&q=${encodeURIComponent(q)}`, { signal: controller.signal });
        if (res.ok) setFound(((await res.json()) as { cities: string[] }).cities);
      } catch {
        // Aborted or offline: keep the previous suggestions.
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, country]);

  const available = results.filter((c) => !selected.some((s) => s.toLowerCase() === c.toLowerCase()));
  const custom = query.trim();
  const canAddCustom = custom.length >= 2 && !results.some((c) => c.toLowerCase() === custom.toLowerCase()) && !selected.some((s) => s.toLowerCase() === custom.toLowerCase());

  return (
    <div className="mt-2">
      <Input aria-label={`Search cities in ${countryName(country)}`} placeholder="Search or type a city" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 max-w-xs" />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {available.slice(0, 16).map((city) => (
          <button key={city} type="button" onClick={() => onAdd(city, false)} className="rounded border border-dashed border-border-strong px-1.5 py-0.5 text-xs text-muted hover:text-text">
            + {city}
          </button>
        ))}
        {canAddCustom ? (
          <button type="button" onClick={() => { onAdd(custom, true); setQuery(""); }} className="rounded border border-dashed border-accent px-1.5 py-0.5 text-xs text-accent">
            + Add &quot;{custom}&quot; as a custom city
          </button>
        ) : null}
        {available.length === 0 && !canAddCustom ? <span className="text-xs text-faint">No more suggestions. Type to search.</span> : null}
      </div>
    </div>
  );
}

/**
 * Multi-select for countries and, within each, cities. The hub lists are
 * shortcuts; every country and any city (searched or typed) can be chosen.
 */
export function LocationPicker({
  countries,
  cities,
  onChange,
}: {
  countries: string[];
  cities: CityChoice[];
  onChange: (countries: string[], cities: CityChoice[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const selected = useMemo(() => new Set(countries), [countries]);

  const setCountries = (next: string[]) => {
    const unique = [...new Set(next)];
    onChange(unique, cities.filter((c) => unique.includes(c.country)));
  };
  const toggle = (code: string) => setCountries(selected.has(code) ? countries.filter((c) => c !== code) : [...countries, code]);

  const visible = COUNTRIES.filter((c) => !filter.trim() || c.name.toLowerCase().includes(filter.trim().toLowerCase()) || c.code.toLowerCase() === filter.trim().toLowerCase());

  return (
    <div className="space-y-4">
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted">Regions</p>
        <div className="flex flex-wrap gap-1.5">
          {REGIONS.map((region) => {
            const all = region.countries.every((c) => selected.has(c));
            return (
              <button
                key={region.id}
                type="button"
                aria-pressed={all}
                onClick={() => setCountries(all ? countries.filter((c) => !region.countries.includes(c)) : [...countries, ...region.countries])}
                className={cx("rounded-md border px-2 py-1 text-xs", all ? "border-text bg-text text-bg" : "border-border-strong text-muted hover:text-text")}
              >
                {region.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="country-filter" className="text-xs font-medium text-muted">
            Countries <span className="font-normal text-faint">({countries.length} selected)</span>
          </label>
          <span className="flex gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setCountries([...countries, ...visible.map((c) => c.code)])}>
              Select all{filter ? " shown" : ""}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCountries(filter ? countries.filter((c) => !visible.some((v) => v.code === c)) : [])}>
              Clear{filter ? " shown" : " all"}
            </Button>
          </span>
        </div>
        <Input id="country-filter" placeholder="Search countries" value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-2 max-w-xs" />
        <div className="grid max-h-52 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto rounded-md border border-border p-2.5 sm:grid-cols-3">
          {visible.map((c) => (
            <label key={c.code} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={selected.has(c.code)} onChange={() => toggle(c.code)} className="size-4 accent-[var(--accent)]" />
              <span className="truncate">{c.name}</span>
            </label>
          ))}
          {visible.length === 0 ? <p className="col-span-full text-sm text-muted">No country matches.</p> : null}
        </div>
      </div>

      {countries.length > 0 ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted">Cities</p>
          <p className="mb-2 text-xs text-faint">With no cities chosen for a country, the whole country is searched.</p>
          <ul className="divide-y divide-border rounded-md border border-border">
            {countries
              .slice()
              .sort(byCountryName)
              .map((code) => {
                const mine = cities.filter((c) => c.country === code);
                return (
                  <li key={code} className="px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium">{countryName(code)}</span>
                        {mine.length === 0 ? <span className="text-xs text-faint">All cities</span> : null}
                        {mine.map((city) => (
                          <span key={city.name} className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-xs">
                            {city.name}
                            <button
                              type="button"
                              aria-label={`Remove ${city.name}`}
                              className="text-faint hover:text-danger"
                              onClick={() => onChange(countries, cities.filter((c) => !(c.country === code && c.name === city.name)))}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                      <span className="flex gap-1">
                        <Button size="sm" variant="ghost" aria-expanded={open === code} onClick={() => setOpen(open === code ? null : code)}>
                          {open === code ? "Done" : "Choose cities"}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => toggle(code)} aria-label={`Remove ${countryName(code)}`}>
                          Remove
                        </Button>
                      </span>
                    </div>
                    {open === code ? (
                      <CitySearch
                        country={code}
                        selected={mine.map((c) => c.name)}
                        onAdd={(name, custom) => onChange(countries, [...cities, { name, country: code, ...(custom ? { custom: true } : {}) }])}
                      />
                    ) : null}
                  </li>
                );
              })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
