import {
  CA_PROVINCES,
  US_STATES,
  cityVariants,
  fold,
  isCountryCode,
  lookupCountry,
  lookupHub,
  lookupStateName,
} from "./data";

export type WorkMode = "remote" | "hybrid" | "onsite";

export type ParsedLocation = {
  country: string | null;
  region: string | null;
  city: string | null;
  workMode: WorkMode | null;
  /** "worldwide" or a short description of where remote work is allowed, when stated. */
  remoteScope: string | null;
};

const REMOTE = /\b(remote|work from home|wfh|telecommute|distributed|anywhere)\b/i;
const HYBRID = /\bhybrid\b/i;
const ONSITE = /\b(on-?site|in-?office|in office)\b/i;
const WORLDWIDE = /\b(worldwide|anywhere|global(ly)?|international)\b/i;
// Work-mode words and multi-country regions: real information, but not a city or a country.
const NOISE =
  /^(remote|hybrid|on-?site|onsite|in-?office|work from home|wfh|anywhere|worldwide|global|international|flexible|multiple locations|various|only|emea|apac|latam|mena|gcc|dach|benelux|nordics|eu|european union|europe|americas|north america|south america|latin america|asia|asia pacific|africa|middle east)$/i;

/** Countries named anywhere in a remote-scope description such as "USA, UK, India". */
export function countriesInText(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const part of text.replace(/[()[\]]/g, ",").split(/,|\/|;|\s+(?:or|and|&)\s+|\s+[-–—]\s+/)) {
    const token = part.replace(/\b(only|remote|based|in)\b/gi, "").trim();
    if (!token) continue;
    const code = lookupCountry(token) ?? (/^[A-Z]{2}$/.test(token) && isCountryCode(token) ? token : undefined);
    if (code) found.add(code);
  }
  return [...found];
}

const titleCase = (s: string) =>
  s
    .split(" ")
    .map((w) => (w.length <= 2 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");

/**
 * Best-effort parse of a free-text job location. Unknown parts stay null:
 * a location we cannot place is recorded as unknown rather than guessed.
 */
export function parseLocation(raw: string | null | undefined): ParsedLocation {
  const result: ParsedLocation = { country: null, region: null, city: null, workMode: null, remoteScope: null };
  const text = (raw ?? "").trim();
  if (!text) return result;

  if (HYBRID.test(text)) result.workMode = "hybrid";
  else if (REMOTE.test(text)) result.workMode = "remote";
  else if (ONSITE.test(text)) result.workMode = "onsite";
  if (result.workMode === "remote" && WORLDWIDE.test(text)) result.remoteScope = "worldwide";

  // "Remote, Canada; Remote, United Kingdom; Remote, United States": one remote
  // role open in several countries. Keep all of them as its scope.
  const segments = text.split(/[;|•·]|\n/).map((s) => s.trim()).filter(Boolean);
  if (segments.length > 1) {
    const parts = segments.map((s) => parseLocation(s));
    const countries = [...new Set(parts.map((p) => p.country).filter((c): c is string => Boolean(c)))];
    if (countries.length > 1 && parts.every((p) => p.workMode === "remote")) {
      return { country: null, region: null, city: null, workMode: "remote", remoteScope: countries.join(", ") };
    }
  }

  // Otherwise use the first of several listed locations ("London or Berlin", "NYC; SF").
  const first = text.split(/\s+(?:or|and|\/)\s+|[;|•·]|\n/)[0];
  const tokens = first
    .replace(/[()[\]]/g, ",")
    .split(/,|\s+[-–—]\s+|:/)
    .map((t) => t.replace(REMOTE, "").replace(HYBRID, "").replace(ONSITE, "").replace(/\b(in|from|based)\b/gi, "").trim())
    .filter((t) => t && !NOISE.test(t));

  if (tokens.length === 0) return result;

  const looksLikePlace = (s: string) => /^[\p{L}][\p{L} .'’-]{1,48}$/u.test(s) && !/\d/.test(s);
  const setRegion = (country: string, region: string) => {
    result.country ??= country;
    result.region ??= region;
  };

  if (tokens.length === 1) {
    const only = tokens[0];
    const hub = lookupHub(only);
    const country = lookupCountry(only);
    if (/^[A-Za-z]{2}$/.test(only)) {
      // A bare two-letter value is a country alias ("UK", "US") or an upper-case ISO code.
      if (country) result.country = country;
      else if (only === only.toUpperCase() && isCountryCode(only)) result.country = only;
    } else if (hub) {
      result.city = hub.city;
      result.country = hub.country;
    } else if (country) {
      result.country = country;
    } else if (looksLikePlace(only)) {
      result.city = titleCase(only.replace(/\s+/g, " "));
    }
    return result;
  }

  // A list of several countries ("USA, UK, India") describes where a role is
  // open, not one place. Recording any single one of them would be wrong.
  const named = tokens.map((t) => (lookupHub(t) ? undefined : lookupCountry(t))).filter((c): c is string => Boolean(c));
  // "Atlanta, Georgia, USA": next to the United States, Georgia is the state.
  if (named.includes("US") && named.includes("GE")) named.splice(named.indexOf("GE"), 1);
  if (new Set(named).size > 1) {
    if (result.workMode === "remote") result.remoteScope ??= first.replace(/[()[\]]/g, " ").replace(REMOTE, "").replace(/\s+/g, " ").replace(/^[\s,:-]+|[\s,:-]+$/g, "");
    return result;
  }

  // "City, Region, Country": the first part is the city, the rest qualify it.
  const cityToken = tokens[0];
  const cityHub = lookupHub(cityToken);
  for (let i = tokens.length - 1; i >= 1; i--) {
    const token = tokens[i];
    if (/^[A-Za-z]{2}$/.test(token)) {
      const upper = token.toUpperCase();
      const alias = lookupCountry(token);
      // Two-letter codes are ambiguous (CA, DE, IN, IL...). Prefer the reading
      // that agrees with a well-known city, then US/Canadian "City, ST" usage.
      if (cityHub?.country === "US" && US_STATES[upper]) setRegion("US", upper);
      else if (cityHub?.country === "CA" && CA_PROVINCES[upper]) setRegion("CA", upper);
      else if (cityHub && (alias === cityHub.country || upper === cityHub.country)) result.country ??= cityHub.country;
      else if (US_STATES[upper]) setRegion("US", upper);
      else if (CA_PROVINCES[upper]) setRegion("CA", upper);
      else if (alias) result.country ??= alias;
      else if (token === upper && isCountryCode(upper)) result.country ??= upper;
      continue;
    }
    const country = lookupCountry(token);
    if (country) {
      result.country ??= country;
      continue;
    }
    const state = lookupStateName(token);
    if (state) setRegion(state.country, state.region);
  }

  if (cityHub && (!result.country || result.country === cityHub.country)) {
    result.city = cityHub.city;
    result.country = cityHub.country;
  } else {
    const asCountry = lookupCountry(cityToken);
    // A country name in first position is a country, never a city.
    if (asCountry) result.country ??= asCountry;
    else if (looksLikePlace(cityToken)) result.city = titleCase(cityToken.replace(/\s+/g, " "));
  }
  return result;
}

export type LocationPreferences = {
  countries: string[];
  cities: { name: string; country: string }[];
  remoteOnly: boolean;
  remoteWorldwide: boolean;
  workModes: string[];
};

export type JobLocation = {
  country: string | null;
  city: string | null;
  workMode: string | null;
  remoteScope: string | null;
  locationText?: string | null;
};

/**
 * Does a job fall inside the user's location preferences?
 * - No countries selected means no location restriction.
 * - If cities are chosen for a country, only those cities match for that country.
 * - Remote jobs match when their country is selected, or when the user accepts
 *   worldwide remote and the job does not restrict itself to another country.
 */
export function matchesLocation(job: JobLocation, prefs: LocationPreferences): { matches: boolean; reason: string } {
  const isRemote = job.workMode === "remote";
  if (prefs.remoteOnly && !isRemote) return { matches: false, reason: "Not a remote role" };
  if (prefs.workModes.length > 0 && job.workMode && !prefs.workModes.includes(job.workMode)) {
    return { matches: false, reason: `Work mode ${job.workMode} is not selected` };
  }
  if (prefs.countries.length === 0) return { matches: true, reason: "No location restriction" };

  // A remote role that lists the countries it is open to ("USA, UK, India").
  const scopeCountries = isRemote && job.remoteScope && job.remoteScope !== "worldwide" ? countriesInText(job.remoteScope) : [];
  if (scopeCountries.some((c) => prefs.countries.includes(c))) {
    return { matches: true, reason: "Remote, open to a selected country" };
  }
  if (isRemote && prefs.remoteWorldwide && (job.remoteScope === "worldwide" || (!job.country && scopeCountries.length === 0))) {
    return { matches: true, reason: "Remote, open worldwide" };
  }
  if (!job.country) return { matches: false, reason: "Location unknown" };
  if (!prefs.countries.includes(job.country)) return { matches: false, reason: "Outside selected countries" };
  if (isRemote) return { matches: true, reason: "Remote within a selected country" };

  const cities = prefs.cities.filter((c) => c.country === job.country);
  if (cities.length === 0) return { matches: true, reason: "In a selected country" };
  if (!job.city) return { matches: false, reason: "City unknown" };

  const jobCity = fold(job.city);
  const text = fold(job.locationText ?? "");
  const hit = cities.some((c) => cityVariants(c.name).some((v) => v === jobCity || (v.length > 3 && text.includes(v))));
  return hit ? { matches: true, reason: "In a selected city" } : { matches: false, reason: "Outside selected cities" };
}
