import type { PreferencesRow } from "@/lib/db/types";
import type { CandidateProfile } from "@/lib/resume/schema";
import { profileFacts } from "@/lib/resume/schema";
import type { MatchCandidate, MatchPreferences } from "./score";

export function candidateFromProfile(profile: CandidateProfile): MatchCandidate {
  const facts = profileFacts(profile);
  const titles = [
    facts.headline,
    ...profile.employment.map((e) => e.title),
    ...profile.search.alternative_titles.map((t) => t.title),
  ].filter((t): t is string => Boolean(t && t.trim()));
  return {
    skills: facts.skills,
    titles: [...new Set(titles)],
    yearsOfExperience: facts.yearsOfExperience,
    experienceLevel: profile.search.experience_level === "unknown" ? null : profile.search.experience_level,
    keywords: profile.search.core_keywords,
    languages: profile.languages.map((l) => l.name),
    hasDegree: profile.education.some((e) => e.degree.trim() !== ""),
  };
}

export function matchPreferences(prefs: PreferencesRow): MatchPreferences {
  return {
    countries: prefs.target_countries,
    cities: prefs.target_cities,
    remoteOnly: prefs.remote_only,
    remoteWorldwide: prefs.remote_worldwide,
    workModes: prefs.work_modes,
    preferredRoles: prefs.preferred_roles,
    excludedRoles: prefs.excluded_roles,
    keywords: prefs.keywords,
    excludedKeywords: prefs.excluded_keywords,
    seniority: prefs.seniority,
    employmentTypes: prefs.employment_types,
    workAuthorization: prefs.work_authorization ?? {},
    weights: prefs.match_weights ?? {},
    learnedSignals: prefs.learned_signals ?? {},
  };
}

/** Role titles to search sources with: the user's targets first, then resume-supported alternatives. */
export function searchKeywords(prefs: PreferencesRow, profile: CandidateProfile): string[] {
  const facts = profileFacts(profile);
  const all = [
    ...prefs.preferred_roles,
    ...profile.search.alternative_titles.map((t) => t.title),
    facts.headline ?? "",
    // The skills the resume leads with, so a search also covers jobs titled by technology.
    ...profile.search.core_keywords.slice(0, 4),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  return all.filter((s) => {
    const key = s.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
