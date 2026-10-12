import { z } from "zod";
import { UNTRUSTED_CONTENT_RULE, wrapUntrusted, type LlmProvider } from "@/lib/llm/types";
import type { CandidateProfile } from "@/lib/resume/schema";
import type { MatchResult } from "./score";

export const LlmMatchSchema = z.object({
  score: z.number(),
  matching_qualifications: z.array(z.string()),
  missing_required_qualifications: z.array(z.string()),
  potential_concerns: z.array(z.string()),
  explanation: z.string(),
  recommended_action: z.enum(["apply", "review", "skip"]),
});
export type LlmMatch = z.infer<typeof LlmMatchSchema>;

const SYSTEM = `You assess how well a candidate fits a job posting, for a job application assistant.

${UNTRUSTED_CONTENT_RULE}

Judge fit on meaning, not shared words: related experience counts (for example PostgreSQL experience is relevant to a role asking for SQL databases), and a matching keyword with no real experience behind it does not.

Rules:
- Use only the candidate facts provided. Never credit the candidate with experience, skills, degrees, certifications, languages or work authorization that are not in their profile.
- "score" is an integer from 0 to 100 for overall fit.
- "missing_required_qualifications": requirements the posting states as mandatory that the profile does not show. List them even when the overall score is high. Do not list nice-to-haves here.
- "potential_concerns": things the candidate should check themselves, such as visa sponsorship, work authorization, location, clearance, or language requirements. State what the posting says; do not guess the candidate's status.
- "matching_qualifications": concrete points of fit, each tied to a fact in the profile.
- "explanation": two or three plain sentences. Say so directly if mandatory requirements appear unmet.
- "recommended_action": "apply" only when no mandatory requirement appears unmet; "review" when there are gaps or open questions; "skip" for a clear mismatch.`;

/** A compact, factual rendering of the profile. Only verified or user-confirmed content goes in. */
export function profileForPrompt(profile: CandidateProfile): string {
  const lines: string[] = [];
  const val = (f: { value: string; provenance: string }) => (f.provenance !== "missing" && f.value.trim() ? f.value.trim() : null);
  const push = (label: string, value: string | null) => value && lines.push(`${label}: ${value}`);
  push("Headline", val(profile.headline));
  push("Summary", val(profile.summary));
  push("Total experience (years)", val(profile.years_of_experience));
  push("Location", val(profile.contact.location));
  push("Work authorization (as stated by the candidate)", val(profile.work_authorization));
  if (profile.skills.length) lines.push(`Skills: ${profile.skills.map((s) => s.name).join(", ")}`);
  for (const job of profile.employment.slice(0, 8)) {
    lines.push(
      `Role: ${job.title} at ${job.company} (${job.start_date || "?"} to ${job.is_current ? "present" : job.end_date || "?"})`,
    );
    for (const h of job.highlights.slice(0, 5)) lines.push(`  - ${h}`);
  }
  for (const p of profile.projects.slice(0, 6)) {
    lines.push(`Project: ${p.name}${p.technologies.length ? ` [${p.technologies.join(", ")}]` : ""}: ${p.description}`);
  }
  for (const e of profile.education.slice(0, 4)) {
    lines.push(`Education: ${[e.degree, e.field_of_study, e.institution].filter(Boolean).join(", ")}`);
  }
  if (profile.certifications.length) lines.push(`Certifications: ${profile.certifications.map((c) => c.name).join("; ")}`);
  if (profile.languages.length) lines.push(`Languages: ${profile.languages.map((l) => `${l.name} (${l.proficiency || "level not stated"})`).join(", ")}`);
  return lines.join("\n");
}

export async function llmMatch(
  llm: LlmProvider,
  profile: CandidateProfile,
  job: { title: string; company: string; locationText: string | null; descriptionText: string | null },
  model?: string,
): Promise<{ match: LlmMatch; model: string }> {
  const prompt = `Candidate profile (verified facts):
${profileForPrompt(profile)}

Job posting:
${wrapUntrusted(
  "job posting",
  `Title: ${job.title}\nCompany: ${job.company}\nLocation: ${job.locationText ?? "not stated"}\n\n${job.descriptionText ?? "(no description provided)"}`,
  24_000,
)}

Assess the fit.`;

  const result = await llm.generateObject({ task: "matching", system: SYSTEM, prompt, schema: LlmMatchSchema, model, maxOutputTokens: 4000 });
  const score = Math.max(0, Math.min(100, Math.round(result.object.score)));
  return { match: { ...result.object, score }, model: result.model };
}

const clip = (items: string[], max: number) => items.map((s) => s.trim()).filter(Boolean).slice(0, max).map((s) => s.slice(0, 400));
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/**
 * Blends the two views. The model can raise or lower the score, but it can
 * never erase a gap the deterministic pass found, and an unmet mandatory
 * requirement from either side blocks an "apply" recommendation.
 */
export function combineMatch(deterministic: MatchResult, llm: LlmMatch): {
  score: number;
  matching: string[];
  missing: string[];
  concerns: string[];
  explanation: string;
  recommendedAction: "apply" | "review" | "skip";
} {
  const missing = union(deterministic.missing, clip(llm.missing_required_qualifications, 8));
  const concerns = union(deterministic.concerns, clip(llm.potential_concerns, 8));
  const matching = union(clip(llm.matching_qualifications, 8), deterministic.matching);
  let score = Math.round(0.45 * deterministic.score + 0.55 * llm.score);
  if (deterministic.excluded) score = Math.min(score, 15);

  let action: "apply" | "review" | "skip" = llm.recommended_action;
  if (deterministic.excluded || score < 40) action = "skip";
  else if (action === "apply" && (missing.length > 0 || score < 65)) action = "review";
  else if (action === "skip" && score >= 60) action = "review";

  return {
    score: Math.max(0, Math.min(100, score)),
    matching,
    missing,
    concerns,
    explanation: llm.explanation.trim().slice(0, 1200) || deterministic.explanation,
    recommendedAction: action,
  };
}
