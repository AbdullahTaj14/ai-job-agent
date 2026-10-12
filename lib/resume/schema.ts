import { z } from "zod";

/**
 * Two schemas live here:
 *  - ResumeExtractionSchema: what the model must return. It is deliberately
 *    free of optional/nullable fields (structured-output schemas handle those
 *    poorly); "not present" is an empty string with provenance "missing".
 *  - CandidateProfileSchema: what we store. Same shape, plus the
 *    "user_confirmed" provenance that only a person can set.
 */

export const ModelProvenance = z.enum(["explicit", "derived", "missing"]);
export const Provenance = z.enum(["explicit", "derived", "missing", "user_confirmed"]);
export type Provenance = z.infer<typeof Provenance>;
export const Confidence = z.enum(["high", "medium", "low"]);

const field = <P extends z.ZodType>(provenance: P) =>
  z.object({
    value: z.string(),
    provenance,
    confidence: Confidence,
    /** Short verbatim quote from the resume supporting the value. */
    evidence: z.string(),
  });

export const SkillCategory = z.enum([
  "language",
  "framework",
  "database",
  "api_integration",
  "cloud_devops",
  "ai_automation",
  "tool",
  "other",
]);

export const ExperienceLevel = z.enum(["intern", "junior", "mid", "senior", "lead", "executive", "unknown"]);

function buildSchema<P extends z.ZodType>(provenance: P) {
  const f = field(provenance);
  return z.object({
    contact: z.object({
      full_name: f,
      email: f,
      phone: f,
      location: f,
      linkedin_url: f,
      github_url: f,
      portfolio_url: f,
    }),
    headline: f,
    summary: f,
    years_of_experience: f,
    work_authorization: f,
    notice_period: f,
    preferred_locations: z.array(z.string()),
    employment: z.array(
      z.object({
        company: z.string(),
        title: z.string(),
        start_date: z.string(),
        end_date: z.string(),
        is_current: z.boolean(),
        location: z.string(),
        highlights: z.array(z.string()),
        provenance,
      }),
    ),
    skills: z.array(
      z.object({
        name: z.string(),
        category: SkillCategory,
        evidence: z.string(),
        provenance,
      }),
    ),
    projects: z.array(
      z.object({
        name: z.string(),
        description: z.string(),
        url: z.string(),
        technologies: z.array(z.string()),
        provenance,
      }),
    ),
    education: z.array(
      z.object({
        institution: z.string(),
        degree: z.string(),
        field_of_study: z.string(),
        start_date: z.string(),
        end_date: z.string(),
        provenance,
      }),
    ),
    certifications: z.array(
      z.object({ name: z.string(), issuer: z.string(), date: z.string(), provenance }),
    ),
    languages: z.array(z.object({ name: z.string(), proficiency: z.string(), provenance })),
    other_qualifications: z.array(z.string()),
    search: z.object({
      concise_profile: z.string(),
      core_keywords: z.array(z.string()),
      alternative_titles: z.array(z.object({ title: z.string(), rationale: z.string() })),
      experience_level: ExperienceLevel,
      keyword_groups: z.array(z.object({ label: z.string(), keywords: z.array(z.string()) })),
      exclusion_criteria: z.array(z.string()),
    }),
  });
}

export const ResumeExtractionSchema = buildSchema(ModelProvenance);
export type ResumeExtraction = z.infer<typeof ResumeExtractionSchema>;

export const CandidateProfileSchema = buildSchema(Provenance).extend({
  /** Things the source check could not find in the resume text. */
  review_flags: z.array(z.object({ path: z.string(), message: z.string() })).default([]),
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;
export type ProfileField = CandidateProfile["headline"];

export const SCALAR_FIELDS = ["headline", "summary", "years_of_experience", "work_authorization", "notice_period"] as const;
export const CONTACT_FIELDS = [
  "full_name",
  "email",
  "phone",
  "location",
  "linkedin_url",
  "github_url",
  "portfolio_url",
] as const;

export function missingField(): ProfileField {
  return { value: "", provenance: "missing", confidence: "low", evidence: "" };
}

export function emptyProfile(): CandidateProfile {
  const m = missingField;
  return {
    contact: {
      full_name: m(),
      email: m(),
      phone: m(),
      location: m(),
      linkedin_url: m(),
      github_url: m(),
      portfolio_url: m(),
    },
    headline: m(),
    summary: m(),
    years_of_experience: m(),
    work_authorization: m(),
    notice_period: m(),
    preferred_locations: [],
    employment: [],
    skills: [],
    projects: [],
    education: [],
    certifications: [],
    languages: [],
    other_qualifications: [],
    search: {
      concise_profile: "",
      core_keywords: [],
      alternative_titles: [],
      experience_level: "unknown",
      keyword_groups: [],
      exclusion_criteria: [],
    },
    review_flags: [],
  };
}

/** 0-100, based only on facts that matter for applying. */
export function profileCompleteness(profile: CandidateProfile): number {
  const has = (f: ProfileField) => f.provenance !== "missing" && f.value.trim() !== "";
  const checks: [boolean, number][] = [
    [has(profile.contact.full_name), 15],
    [has(profile.contact.email), 15],
    [has(profile.contact.phone), 8],
    [has(profile.contact.location), 7],
    [has(profile.headline), 10],
    [has(profile.summary), 5],
    [profile.employment.length > 0, 15],
    [profile.skills.length >= 3, 12],
    [profile.education.length > 0, 6],
    [has(profile.contact.linkedin_url) || has(profile.contact.github_url) || has(profile.contact.portfolio_url), 4],
    [has(profile.years_of_experience), 3],
  ];
  return checks.reduce((sum, [ok, weight]) => sum + (ok ? weight : 0), 0);
}

/** Plain facts other modules need, with missing values as null (never invented). */
export type ProfileFacts = {
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  linkedin: string | null;
  github: string | null;
  portfolio: string | null;
  headline: string | null;
  summary: string | null;
  yearsOfExperience: number | null;
  currentCompany: string | null;
  currentTitle: string | null;
  workAuthorization: string | null;
  noticePeriod: string | null;
  skills: string[];
  educationSummary: string | null;
};

export function profileFacts(profile: CandidateProfile): ProfileFacts {
  const v = (f: ProfileField) => (f.provenance !== "missing" && f.value.trim() ? f.value.trim() : null);
  const fullName = v(profile.contact.full_name);
  const parts = fullName ? fullName.split(/\s+/) : [];
  const years = v(profile.years_of_experience);
  const yearsNum = years ? Number.parseFloat(years.replace(/[^0-9.]/g, "")) : Number.NaN;
  const current = profile.employment.find((e) => e.is_current) ?? profile.employment[0];
  const edu = profile.education[0];
  return {
    fullName,
    firstName: parts.length ? parts[0] : null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
    email: v(profile.contact.email),
    phone: v(profile.contact.phone),
    location: v(profile.contact.location),
    linkedin: v(profile.contact.linkedin_url),
    github: v(profile.contact.github_url),
    portfolio: v(profile.contact.portfolio_url),
    headline: v(profile.headline),
    summary: v(profile.summary),
    yearsOfExperience: Number.isFinite(yearsNum) ? yearsNum : null,
    currentCompany: current?.company?.trim() || null,
    currentTitle: current?.title?.trim() || v(profile.headline),
    workAuthorization: v(profile.work_authorization),
    noticePeriod: v(profile.notice_period),
    skills: profile.skills.map((s) => s.name.trim()).filter(Boolean),
    educationSummary: edu
      ? [edu.degree, edu.field_of_study, edu.institution].map((s) => s.trim()).filter(Boolean).join(", ") || null
      : null,
  };
}
