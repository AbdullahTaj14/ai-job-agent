import { City } from "country-state-city";
import { fold } from "./data";

/**
 * Finds the country of a city given only its name, using the full city
 * dataset. It answers only when the name belongs to exactly one country:
 * "Kassel" resolves to Germany, "Springfield" resolves to nothing.
 * Server/worker only (the dataset is large), and built on first use.
 */
let index: Map<string, string | null> | null = null;

function build(): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const city of City.getAllCities()) {
    const key = fold(city.name);
    if (key.length < 4) continue;
    const existing = map.get(key);
    if (existing === undefined) map.set(key, city.countryCode);
    else if (existing !== city.countryCode) map.set(key, null); // same name in several countries: ambiguous
  }
  return map;
}

export function countryOfUniqueCity(city: string | null | undefined): string | null {
  if (!city) return null;
  index ??= build();
  return index.get(fold(city)) ?? null;
}
