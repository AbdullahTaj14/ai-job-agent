import { inferSeniority, jaccard, titleTokens, type SeniorityLevel } from "@/lib/jobs/text";
import { countryName, fold } from "@/lib/locations/data";
import { matchesLocation, type LocationPreferences } from "@/lib/locations/normalize";
import { canonicalSkill, findSkills, splitRequirements } from "./skills";

export type MatchJob = {
  title: string;
  company: string;
  descriptionText: string | null;
  country: string | null;
  city: string | null;
  workMode: string | null;
  remoteScope: string | null;
  locationText: string | null;
  employmentType: string | null;
  experienceLevel: string | null;
};

export type MatchCandidate = {
  skills: string[];
  /** Headline, past job titles and resume-supported alternative titles. */
  titles: string[];
  yearsOfExperience: number | null;
  experienceLevel: string | null;
  keywords: string[];
  languages: string[];
  hasDegree: boolean;
};

export type MatchPreferences = LocationPreferences & {
  preferredRoles: string[];
  excludedRoles: string[];
  keywords: string[];
  excludedKeywords: string[];
  seniority: string[];
  employmentTypes: string[];
  /** country code -> the user's own statement, e.g. "authorized" | "needs_sponsorship". */
  workAuthorization: Record<string, string>;
  weights?: Partial<Record<FactorKey, number>>;
  learnedSignals?: LearnedSignals;
};

export type LearnedSignals = { titleTokens?: Record<string, number>; companies?: Record<string, number> };

export type FactorKey = "skills" | "title" | "experience" | "location" | "keywords" | "workMode" | "employmentType";

export const DEFAULT_WEIGHTS: Record<FactorKey, number> = {
  skills: 0.35,
  title: 0.25,
  experience: 0.15,
  location: 0.1,
  keywords: 0.1,
  workMode: 0.025,
  employmentType: 0.025,
};

export type MatchResult = {
  score: number;
  factors: Record<FactorKey, { score: number; weight: number; note: string }> & { feedbackAdjustment: number };
  matching: string[];
  missing: string[];
  concerns: string[];
  explanation: string;
  recommendedAction: "apply" | "review" | "skip";
  requiredSkills: string[];
  preferredSkills: string[];
  excluded: boolean;
};

const LEVEL_ORDER: SeniorityLevel[] = ["intern", "junior", "mid", "senior", "lead", "executive"];
const levelIndex = (level: string | null | undefined) => LEVEL_ORDER.indexOf(level as SeniorityLevel);

function normaliseWeights(custom?: Partial<Record<FactorKey, number>>): Record<FactorKey, number> {
  const merged = { ...DEFAULT_WEIGHTS };
  for (const key of Object.keys(DEFAULT_WEIGHTS) as FactorKey[]) {
    const v = custom?.[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) merged[key] = v;
  }
  const total = Object.values(merged).reduce((a, b) => a + b, 0);
  if (total <= 0) return { ...DEFAULT_WEIGHTS };
  for (const key of Object.keys(merged) as FactorKey[]) merged[key] /= total;
  return merged;
}

/** The lowest number of years the posting asks for, if it states one. */
export function requiredYears(text: string): number | null {
  let min: number | null = null;
  const pattern = /(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|to)?\s*(?:\d{1,2})?\s*\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+\w+){0,4}?\s*(?:experience|exp\b)?/gi;
  for (const m of text.matchAll(pattern)) {
    const window = text.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + m[0].length + 40);
    if (!/experience|exp\b|background|track record|working|professional/i.test(window)) continue;
    const n = Number(m[1]);
    if (n >= 1 && n <= 25 && (min === null || n < min)) min = n;
  }
  return min;
}

const AUTH_PATTERNS: [RegExp, string][] = [
  [/\b(no|not|unable to|cannot|can ?not|won'?t|will not|do(es)? not)\b[^.\n]{0,40}\b(visa )?sponsor/i, "The posting says visa sponsorship is not available"],
  [/\b(must|need to|required to)\b[^.\n]{0,40}\b(be )?(legally )?(authori[sz]ed|eligible|entitled)\b[^.\n]{0,25}\bwork\b/i, "The posting requires existing authorization to work in the country"],
  [/\b(valid|existing|current)\b[^.\n]{0,20}\b(work (permit|visa)|right to work)\b/i, "The posting asks for an existing work permit or right to work"],
  [/\b(security clearance|secret clearance|ts\/sci|sc cleared|dv cleared)\b/i, "The posting requires a security clearance"],
  [/\b(citizens? only|must be (a )?(us|u\.s\.|uk|eu|uae|saudi|gcc) (citizen|national))\b/i, "The posting is limited to citizens or nationals"],
  [/\b(saudi|emirati|uae|qatari|kuwaiti|omani|bahraini) nationals? only\b|\bsaudi[sz]ation\b|\bemirati[sz]ation\b/i, "The posting is reserved for nationals under a localisation programme"],
];

const LANGUAGE_REQUIREMENT =
  /\b(fluent|fluency|native|proficien(t|cy)|business[- ]level|professional working)\b[^.\n]{0,25}\b(arabic|german|french|spanish|dutch|italian|portuguese|japanese|mandarin|chinese|korean|swedish|danish|polish|hindi|turkish|hebrew)\b|\b(arabic|german|french|spanish|dutch|italian|portuguese|japanese|mandarin|chinese|korean|swedish|danish|polish|hindi|turkish|hebrew)\b[^.\n]{0,20}\b(speaker|speaking|is (a )?must|required|fluen|native|proficien)/gi;
const LANGUAGES =
  /arabic|german|french|spanish|dutch|italian|portuguese|japanese|mandarin|chinese|korean|swedish|danish|polish|hindi|turkish|hebrew/i;

const DEGREE_REQUIREMENT =
  /\b(bachelor'?s?|master'?s?|b\.?sc|m\.?sc|b\.?tech|m\.?tech|b\.?e\b|phd|degree)\b[^.\n]{0,60}\b(required|must|minimum|essential)\b|\b(required|must have|minimum)\b[^.\n]{0,40}\b(bachelor'?s?|master'?s?|degree)\b/i;

/**
 * Deterministic match score. It is transparent on purpose: every point comes
 * from a named factor, and gaps are reported even when the total is high.
 * A high score never means every mandatory requirement is met.
 */
export function scoreJob(job: MatchJob, candidate: MatchCandidate, prefs: MatchPreferences): MatchResult {
  const weights = normaliseWeights(prefs.weights);
  const description = job.descriptionText ?? "";
  const haystack = `${job.title}\n${description}`;
  const matching: string[] = [];
  const missing: string[] = [];
  const concerns: string[] = [];

  // --- skills ---------------------------------------------------------------
  const candidateSkills = new Set(candidate.skills.map(canonicalSkill));
  const { required: requiredText, preferred: preferredText } = splitRequirements(description);
  // A skill named in both sections counts as required.
  const requiredOnly = findSkills(`${job.title}\n${requiredText}`, candidate.skills);
  const preferredOnly = findSkills(preferredText, candidate.skills).filter((s) => !requiredOnly.includes(s));

  const haveRequired = requiredOnly.filter((s) => candidateSkills.has(s));
  const lackRequired = requiredOnly.filter((s) => !candidateSkills.has(s));
  const havePreferred = preferredOnly.filter((s) => candidateSkills.has(s));

  let skillsScore: number;
  let skillsNote: string;
  if (requiredOnly.length + preferredOnly.length === 0) {
    skillsScore = 50;
    skillsNote = "The posting names no recognisable skills, so this factor is neutral.";
  } else {
    const req = requiredOnly.length ? haveRequired.length / requiredOnly.length : 1;
    const pref = preferredOnly.length ? havePreferred.length / preferredOnly.length : req;
    skillsScore = Math.round(100 * (0.8 * req + 0.2 * pref));
    skillsNote = `${haveRequired.length} of ${requiredOnly.length} skills in the requirements match the resume.`;
  }
  if (haveRequired.length) matching.push(`Skills on your resume that the posting asks for: ${haveRequired.slice(0, 10).join(", ")}`);
  if (havePreferred.length) matching.push(`Nice-to-have skills you have: ${havePreferred.slice(0, 6).join(", ")}`);
  if (lackRequired.length) missing.push(`Skills in the requirements that are not on your resume: ${lackRequired.slice(0, 10).join(", ")}`);

  // --- title ----------------------------------------------------------------
  const jobTokens = titleTokens(job.title);
  const seniorityWords = new Set(["senior", "junior", "lead", "principal", "staff", "mid", "intern", "associate", "head", "manager"]);
  const strip = (tokens: Set<string>) => new Set([...tokens].filter((t) => !seniorityWords.has(t)));
  const coreJob = strip(jobTokens);
  let bestTitle = 0;
  let bestTitleName = "";
  for (const t of [...prefs.preferredRoles, ...candidate.titles]) {
    const sim = jaccard(coreJob, strip(titleTokens(t)));
    if (sim > bestTitle) {
      bestTitle = sim;
      bestTitleName = t;
    }
  }
  const titleScore = Math.round(Math.min(1, bestTitle * 1.35) * 100);
  const titleNote = bestTitleName ? `Closest to "${bestTitleName}".` : "No target role or past title resembles this one.";
  if (bestTitle >= 0.5) matching.push(`The role title is close to "${bestTitleName}"`);

  const foldedTitle = fold(job.title);
  const excludedRole = prefs.excludedRoles.find((r) => r.trim() && foldedTitle.includes(fold(r)));
  const excludedKeyword = prefs.excludedKeywords.find((k) => k.trim() && fold(haystack).includes(fold(k)));
  const excluded = Boolean(excludedRole || excludedKeyword);
  if (excludedRole) concerns.push(`The title matches a role you excluded ("${excludedRole}")`);
  if (excludedKeyword) concerns.push(`The posting contains a keyword you excluded ("${excludedKeyword}")`);

  // --- experience -----------------------------------------------------------
  const years = requiredYears(description);
  const jobLevel = job.experienceLevel ?? inferSeniority(job.title);
  let experienceScore = 60;
  let experienceNote = "The posting does not state an experience requirement.";
  if (years !== null) {
    if (candidate.yearsOfExperience === null) {
      experienceScore = 50;
      experienceNote = `Asks for ${years}+ years; your total experience is not recorded.`;
      concerns.push(`The posting asks for ${years}+ years of experience and your profile has no total recorded`);
    } else {
      const gap = years - candidate.yearsOfExperience;
      experienceScore = gap <= 0 ? 100 : gap <= 1 ? 70 : gap <= 2 ? 45 : 15;
      experienceNote = `Asks for ${years}+ years; your profile shows ${candidate.yearsOfExperience}.`;
      if (gap <= 0) matching.push(`Meets the stated experience requirement (${years}+ years)`);
      else missing.push(`Asks for ${years}+ years of experience; your profile shows ${candidate.yearsOfExperience}`);
    }
  } else if (jobLevel && candidate.experienceLevel && levelIndex(candidate.experienceLevel) >= 0) {
    const diff = levelIndex(jobLevel) - levelIndex(candidate.experienceLevel);
    experienceScore = diff <= 0 ? (diff < -1 ? 60 : 100) : diff === 1 ? 55 : 20;
    experienceNote = `Role level looks ${jobLevel}; your profile reads as ${candidate.experienceLevel}.`;
    if (diff >= 2) concerns.push(`The role looks considerably more senior (${jobLevel}) than your profile (${candidate.experienceLevel})`);
    if (diff < -1) concerns.push(`The role looks more junior (${jobLevel}) than your profile (${candidate.experienceLevel})`);
  }
  if (prefs.seniority.length && jobLevel && !prefs.seniority.includes(jobLevel)) {
    experienceScore = Math.min(experienceScore, 40);
    concerns.push(`Seniority "${jobLevel}" is not one you selected`);
  }

  // --- location, work mode, employment type ---------------------------------
  const loc = matchesLocation(job, prefs);
  const locationScore = loc.matches ? 100 : 0;
  if (!loc.matches) concerns.push(`Location: ${loc.reason}`);

  let workModeScore = 70;
  let workModeNote = "Work mode not stated.";
  if (job.workMode) {
    const ok = prefs.workModes.length === 0 || prefs.workModes.includes(job.workMode);
    workModeScore = ok ? 100 : 0;
    workModeNote = `${job.workMode}${ok ? "" : " (not selected)"}`;
  }

  let employmentScore = 70;
  let employmentNote = "Employment type not stated.";
  if (job.employmentType) {
    const ok = prefs.employmentTypes.length === 0 || prefs.employmentTypes.includes(job.employmentType);
    employmentScore = ok ? 100 : 0;
    employmentNote = `${job.employmentType.replace("_", " ")}${ok ? "" : " (not selected)"}`;
    if (!ok) concerns.push(`Employment type "${job.employmentType.replace("_", " ")}" is not one you selected`);
  }

  // --- keywords -------------------------------------------------------------
  const wanted = [...new Set([...prefs.keywords, ...candidate.keywords].map((k) => k.trim()).filter(Boolean))].slice(0, 30);
  const foldedHaystack = fold(haystack);
  const hits = wanted.filter((k) => foldedHaystack.includes(fold(k)));
  const keywordsScore = wanted.length ? Math.round(Math.min(1, hits.length / Math.min(wanted.length, 6)) * 100) : 50;
  const keywordsNote = wanted.length ? `${hits.length} of your keywords appear in the posting.` : "No keywords configured.";

  // --- declarations the candidate has to make themselves ---------------------
  for (const [pattern, message] of AUTH_PATTERNS) {
    if (!pattern.test(description)) continue;
    const stated = job.country ? prefs.workAuthorization[job.country] : undefined;
    if (stated === "authorized" && !/clearance|citizen|national/i.test(message)) continue;
    concerns.push(
      `${message}${job.country ? ` (${countryName(job.country)})` : ""}. Confirm your own status before applying; the agent will not answer this for you.`,
    );
    break;
  }
  const requiredLanguages = new Set<string>();
  for (const m of description.matchAll(LANGUAGE_REQUIREMENT)) {
    const lang = m[0].match(LANGUAGES)?.[0];
    if (lang) requiredLanguages.add(lang.toLowerCase());
  }
  const knownLanguages = candidate.languages.map((l) => l.toLowerCase());
  for (const lang of requiredLanguages) {
    if (!knownLanguages.some((l) => l.includes(lang) || (lang === "mandarin" && l.includes("chinese")))) {
      missing.push(`Requires ${lang.charAt(0).toUpperCase() + lang.slice(1)}, which is not listed on your resume`);
    }
  }
  if (DEGREE_REQUIREMENT.test(description) && !candidate.hasDegree) {
    missing.push("States a degree requirement and no degree is recorded on your profile");
  }

  // --- total ----------------------------------------------------------------
  const factorScores: Record<FactorKey, number> = {
    skills: skillsScore,
    title: titleScore,
    experience: experienceScore,
    location: locationScore,
    keywords: keywordsScore,
    workMode: workModeScore,
    employmentType: employmentScore,
  };
  const notes: Record<FactorKey, string> = {
    skills: skillsNote,
    title: titleNote,
    experience: experienceNote,
    location: loc.reason,
    keywords: keywordsNote,
    workMode: workModeNote,
    employmentType: employmentNote,
  };
  let total = 0;
  for (const key of Object.keys(factorScores) as FactorKey[]) total += factorScores[key] * weights[key];

  // Explicit feedback nudges ranking; it never changes the candidate's facts.
  let adjustment = 0;
  const signals = prefs.learnedSignals;
  if (signals) {
    for (const token of coreJob) adjustment += signals.titleTokens?.[token] ?? 0;
    // Feedback is mostly about the kind of role; the employer counts for less.
    adjustment += (signals.companies?.[fold(job.company)] ?? 0) * 0.5;
    adjustment = Math.max(-10, Math.min(10, Math.round(adjustment * 2)));
  }

  let score = Math.round(total + adjustment);
  if (excluded) score = Math.min(score, 15);
  if (!loc.matches) score = Math.min(score, 35);
  score = Math.max(0, Math.min(100, score));

  const recommendedAction: MatchResult["recommendedAction"] =
    excluded || score < 45 ? "skip" : score >= 70 && missing.length === 0 ? "apply" : "review";

  const explanation = [
    `Score ${score}/100.`,
    skillsNote,
    titleNote,
    experienceNote,
    missing.length ? `${missing.length} stated requirement${missing.length === 1 ? "" : "s"} may not be met, so review before applying.` : "",
    adjustment !== 0 ? `Adjusted ${adjustment > 0 ? "+" : ""}${adjustment} from your earlier relevance feedback.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const factors = Object.fromEntries(
    (Object.keys(factorScores) as FactorKey[]).map((key) => [
      key,
      { score: factorScores[key], weight: Math.round(weights[key] * 1000) / 1000, note: notes[key] },
    ]),
  ) as Record<FactorKey, { score: number; weight: number; note: string }>;

  return {
    score,
    factors: { ...factors, feedbackAdjustment: adjustment },
    matching,
    missing,
    concerns,
    explanation,
    recommendedAction,
    requiredSkills: requiredOnly,
    preferredSkills: preferredOnly,
    excluded,
  };
}

/**
 * Rebuilds ranking signals from the user's explicit feedback. Tokens that
 * appear in both relevant and not-relevant titles cancel out.
 */
export function learnSignals(feedback: { title: string; company: string; feedback: "relevant" | "not_relevant" }[]): LearnedSignals {
  const titleTokensMap: Record<string, number> = {};
  const companies: Record<string, number> = {};
  const generic = new Set(["engineer", "developer", "senior", "junior", "lead", "manager", "specialist", "associate"]);
  for (const row of feedback) {
    const delta = row.feedback === "relevant" ? 1 : -1;
    for (const token of titleTokens(row.title)) {
      if (generic.has(token)) continue;
      titleTokensMap[token] = (titleTokensMap[token] ?? 0) + delta;
    }
    const company = fold(row.company);
    companies[company] = (companies[company] ?? 0) + delta;
  }
  const prune = (map: Record<string, number>) =>
    Object.fromEntries(Object.entries(map).filter(([, v]) => v !== 0).map(([k, v]) => [k, Math.max(-3, Math.min(3, v))]));
  return { titleTokens: prune(titleTokensMap), companies: prune(companies) };
}
