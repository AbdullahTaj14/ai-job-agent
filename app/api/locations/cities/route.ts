import { City } from "country-state-city";
import { requireUserApi } from "@/lib/auth/dal";
import { api } from "@/lib/http";
import { fold, hubsForCountry, isCountryCode } from "@/lib/locations/data";

/** City search within a country, backed by the full country-state-city dataset. */
export const GET = api(async (request: Request) => {
  await requireUserApi();
  const params = new URL(request.url).searchParams;
  const country = (params.get("country") ?? "").toUpperCase();
  const query = fold(params.get("q") ?? "").slice(0, 60);
  if (!isCountryCode(country)) return Response.json({ cities: [] });

  const hubs = hubsForCountry(country);
  if (!query) return Response.json({ cities: hubs.slice(0, 30) });

  const seen = new Set<string>();
  const starts: string[] = [];
  const contains: string[] = [];
  for (const name of [...hubs, ...(City.getCitiesOfCountry(country) ?? []).map((c) => c.name)]) {
    const key = fold(name);
    if (seen.has(key)) continue;
    if (key.startsWith(query)) starts.push(name);
    else if (query.length >= 3 && key.includes(query)) contains.push(name);
    else continue;
    seen.add(key);
    if (starts.length >= 30) break;
  }
  return Response.json({ cities: [...starts, ...contains].slice(0, 30) });
});
