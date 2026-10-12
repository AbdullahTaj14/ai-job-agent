import { countryName, lookupCountry } from "@/lib/locations/data";
import type { ProfileFacts } from "@/lib/resume/schema";

/**
 * Maps the fields of an application form to the candidate's verified data.
 * This module never invents an answer: a value comes from the confirmed
 * profile, from an answer the user typed into the answer bank, or the field
 * is reported as needing the user.
 */

export type FormFieldType =
  | "text" | "email" | "tel" | "url" | "number" | "date" | "textarea"
  | "select" | "radio" | "checkbox" | "combobox" | "file";

export type FormField = {
  id: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  name?: string;
  options?: { value: string; label: string }[];
  accept?: string;
};

export type FieldKind =
  | "first_name" | "last_name" | "full_name" | "email" | "phone"
  | "address" | "city" | "region" | "country" | "postal_code" | "location"
  | "linkedin" | "github" | "portfolio"
  | "current_company" | "current_title" | "years_experience" | "education" | "skills"
  | "work_authorization" | "sponsorship" | "relocation" | "notice_period" | "salary" | "availability"
  | "demographic" | "legal_declaration" | "consent" | "referral_source"
  | "cover_letter" | "resume" | "additional_document" | "custom";

/** Answers a person must give themselves. Never filled from inference or by AI. */
export const SENSITIVE_KINDS: ReadonlySet<FieldKind> = new Set([
  "work_authorization", "sponsorship", "salary", "demographic", "legal_declaration", "consent",
  "relocation", "notice_period", "availability",
]);

/**
 * For these, an approved answer applies to that exact question wording only.
 * "Are you authorised to work in the UK?" and "...in the US?" are different questions.
 */
const EXACT_QUESTION_ONLY: ReadonlySet<FieldKind> = new Set([
  "work_authorization", "sponsorship", "demographic", "legal_declaration", "consent", "custom",
]);

const RULES: [FieldKind, RegExp][] = [
  ["cover_letter", /cover letter|motivation(al)? letter|letter of motivation/],
  ["resume", /resume|résumé|\bcv\b|curriculum vitae/],
  ["first_name", /first name|given name|forename|^first$/],
  ["last_name", /last name|surname|family name|^last$/],
  ["full_name", /^(full |your |legal |candidate )?name\b|full name/],
  ["linkedin", /linkedin/],
  ["github", /github/],
  ["sponsorship", /sponsor/],
  ["work_authorization", /authori[sz]ed to work|legally (authori[sz]ed|permitted|allowed|eligible|entitled)|right to work|work (permit|authori[sz]ation|eligibility|visa)|eligible to work|visa status|citizenship|nationality|immigration status/],
  ["demographic", /gender|\brace\b|ethnic|veteran|disabilit|sexual orientation|pronoun|date of birth|birth ?date|\bage\b|marital|religio|hispanic|latino|military status/],
  ["legal_declaration", /criminal|convict|felony|background check|non-?compete|non-?solicit|non-?disclosure|restrictive covenant|employment agreements?|post-employment|subject to any|\bcertify\b|i (hereby )?(declare|attest)|terminated|dismissed|disciplinary|conflict of interest|related to (an|any) employee|previously (worked|employed|applied)|worked (at|for) .* before/],
  ["consent", /privacy (policy|notice|statement)|terms (and|&) conditions|terms of (use|service)|\bconsent\b|gdpr|data (processing|protection|retention)|i agree|i acknowledge|i have read/],
  ["salary", /salary|compensation|pay (expectation|requirement|range)|expected (ctc|pay|package)|\bctc\b|desired (pay|rate)|rate expectation|remuneration/],
  ["notice_period", /notice period|notice\b/],
  ["availability", /availab|start date|when (can|could|would) you (start|join)|earliest (start|joining)|joining date/],
  ["relocation", /relocat/],
  ["years_experience", /years? of (relevant |professional |total |work(ing)? )?experience|how many years|total experience|experience \(years\)/],
  ["current_company", /current (company|employer|organi[sz]ation)|present employer|most recent (company|employer)|company name|^company$|^employer$|^organi[sz]ation$/],
  ["current_title", /current (job )?(title|position|role|designation)|job title|^title$|most recent (title|position)|^designation$/],
  ["email", /e-?mail/],
  ["phone", /phone|mobile|telephone|contact number|whatsapp|cell\b/],
  ["portfolio", /portfolio|personal (site|website|page)|website|\bblog\b/],
  ["education", /education|degree|university|college|school|qualification/],
  ["skills", /\bskills\b|technologies|tech stack/],
  ["postal_code", /postal|zip|post ?code/],
  ["country", /^country\b|country of residence|which country/],
  ["region", /^(state|province|region)\b|state\/province/],
  ["city", /^city\b|\btown\b|current city/],
  ["address", /address|street/],
  ["location", /location|where are you (based|located)|city and country|residence/],
  ["referral_source", /how did you (hear|find|learn)|\bsource\b|referr|where did you (hear|find)/],
];

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[*✱:]+\s*$/g, "").replace(/\(required\)|\(optional\)/g, "").trim();

/**
 * A yes/no question ("Are you...", "Have you...") is never a request for a
 * profile fact, even if it mentions one: "Are you bound by an agreement with
 * your current employer?" must not be answered with the employer's name.
 */
const YES_NO_QUESTION = /^(are|do|does|did|have|has|will|would|can|could|is|were|was)\b/;
const FACT_KINDS: ReadonlySet<FieldKind> = new Set([
  "first_name", "last_name", "full_name", "email", "phone", "linkedin", "github", "portfolio",
  "current_company", "current_title", "education", "skills", "address", "city", "region", "country", "postal_code", "location",
]);

/** Stable identifier for a question's wording, used as the answer-bank key. */
export function questionKey(label: string): string {
  return norm(label)
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export function classifyField(field: FormField, fileIndex = 0): FieldKind {
  const label = norm(`${field.label}`);
  const hay = `${label} ${norm(field.name ?? "").replace(/[_\-[\].]/g, " ")}`;
  if (field.type === "file") {
    if (/cover letter|motivation/.test(hay)) return "cover_letter";
    if (/resume|résumé|\bcv\b|curriculum/.test(hay)) return "resume";
    // An unlabelled first upload on an application form is the resume.
    return fileIndex === 0 && !/transcript|portfolio|certificate|reference|other|additional|photo|id\b/.test(hay) ? "resume" : "additional_document";
  }
  for (const [kind, pattern] of RULES) {
    if (kind === "resume") continue;
    if (!pattern.test(label)) continue;
    if (FACT_KINDS.has(kind) && YES_NO_QUESTION.test(label)) return "custom";
    return kind;
  }
  // Fall back to the control's name attribute only for unambiguous contact fields.
  for (const [kind, pattern] of RULES) {
    if (["first_name", "last_name", "email", "phone", "linkedin", "github"].includes(kind) && pattern.test(hay)) return kind;
  }
  return "custom";
}

export type MappedField = {
  field: FormField;
  kind: FieldKind;
  sensitive: boolean;
  questionKey: string;
  status: "filled" | "skipped" | "missing" | "needs_user";
  /** For choice fields this is the chosen option's `value`. */
  value?: string;
  /** Human-readable version of the value, for review. */
  display?: string;
  source?: "profile" | "approved_answer" | "cover_letter" | "resume";
  reason?: string;
};

export type ApprovedAnswer = { questionKey: string; answer: string };

export type MappingInput = {
  facts: ProfileFacts;
  answers: ApprovedAnswer[];
  coverLetter: string | null;
  hasResume: boolean;
};

const YES = /^(yes|y|true|i do|i am|i have|i will|agree|accept)\b/i;
const NO = /^(no|n|false|i do not|i don't|i am not|i'm not|i will not|i won't|none)\b/i;

/** Picks the option that expresses the given answer, or null if none clearly does. */
export function matchOption(options: { value: string; label: string }[], answer: string): { value: string; label: string } | null {
  const a = norm(answer);
  if (!a) return null;
  const exact = options.find((o) => norm(o.label) === a || norm(o.value) === a);
  if (exact) return exact;
  if (YES.test(a)) {
    const yes = options.filter((o) => YES.test(norm(o.label)));
    if (yes.length === 1) return yes[0];
  }
  if (NO.test(a)) {
    const no = options.filter((o) => NO.test(norm(o.label)));
    if (no.length === 1) return no[0];
  }
  const contains = options.filter((o) => norm(o.label).includes(a) || (a.length > 3 && a.includes(norm(o.label)) && norm(o.label).length > 3));
  return contains.length === 1 ? contains[0] : null;
}

/** "3-5 years", "5+", "Less than 1 year" -> does `years` fall in the option's range? */
export function matchYearsOption(options: { value: string; label: string }[], years: number): { value: string; label: string } | null {
  for (const o of options) {
    const l = norm(o.label);
    const range = l.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/);
    if (range && years >= Number(range[1]) && years <= Number(range[2])) return o;
    const plus = l.match(/(\d+)\s*\+|more than (\d+)|over (\d+)|(\d+) or more/);
    if (plus) {
      const n = Number(plus[1] ?? plus[2] ?? plus[3] ?? plus[4]);
      if (years >= n) return o;
    }
    const less = l.match(/less than (\d+)|under (\d+)|<\s*(\d+)/);
    if (less && years < Number(less[1] ?? less[2] ?? less[3])) return o;
    const single = l.match(/^(\d+)\s*(years?)?$/);
    if (single && Math.round(years) === Number(single[1])) return o;
  }
  return null;
}

function profileValue(kind: FieldKind, facts: ProfileFacts): string | null {
  switch (kind) {
    case "first_name": return facts.firstName;
    case "last_name": return facts.lastName;
    case "full_name": return facts.fullName;
    case "email": return facts.email;
    case "phone": return facts.phone;
    case "linkedin": return facts.linkedin;
    case "github": return facts.github;
    case "portfolio": return facts.portfolio;
    case "current_company": return facts.currentCompany;
    case "current_title": return facts.currentTitle;
    case "years_experience": return facts.yearsOfExperience !== null ? String(facts.yearsOfExperience) : null;
    case "education": return facts.educationSummary;
    case "skills": return facts.skills.length ? facts.skills.join(", ") : null;
    case "location": return facts.location;
    case "city": return facts.location ? facts.location.split(",")[0].trim() : null;
    case "country": {
      if (!facts.location) return null;
      const last = facts.location.split(",").pop()!.trim();
      const code = lookupCountry(last);
      return code ? countryName(code) : null;
    }
    // Stated on the resume in so many words, so it counts as verified profile data.
    case "notice_period": return facts.noticePeriod;
    default: return null;
  }
}

export function mapFields(fields: FormField[], input: MappingInput): MappedField[] {
  const bank = new Map(input.answers.map((a) => [a.questionKey, a.answer.trim()]));
  let fileIndex = 0;

  return fields.map((field): MappedField => {
    const kind = classifyField(field, field.type === "file" ? fileIndex++ : 0);
    const sensitive = SENSITIVE_KINDS.has(kind);
    const key = questionKey(field.label) || `${kind}`;
    const base = { field, kind, sensitive, questionKey: key };
    const unanswered = (reason: string): MappedField =>
      field.required
        ? { ...base, status: sensitive || kind === "custom" ? "needs_user" : "missing", reason }
        : { ...base, status: "skipped", reason: "Optional and no verified answer" };

    // --- files -------------------------------------------------------------
    if (field.type === "file") {
      if (kind === "resume") {
        return input.hasResume
          ? { ...base, status: "filled", display: "Your selected resume", source: "resume" }
          : { ...base, status: "missing", reason: "No resume selected" };
      }
      return field.required
        ? { ...base, status: "needs_user", reason: `The form requires an uploaded document ("${field.label || "attachment"}") that the agent does not have` }
        : { ...base, status: "skipped", reason: "Optional document" };
    }

    // --- find a verified answer --------------------------------------------
    let answer: string | null = null;
    let source: MappedField["source"];

    const exact = bank.get(key);
    const byKind = EXACT_QUESTION_ONLY.has(kind) ? undefined : bank.get(kind);
    if (exact) {
      answer = exact;
      source = "approved_answer";
    } else if (kind === "cover_letter" && input.coverLetter?.trim()) {
      answer = input.coverLetter.trim();
      source = "cover_letter";
    } else if (byKind) {
      answer = byKind;
      source = "approved_answer";
    } else {
      const fromProfile = profileValue(kind, input.facts);
      if (fromProfile) {
        answer = fromProfile;
        source = "profile";
      }
    }

    if (!answer) {
      if (kind === "cover_letter") return unanswered("No approved cover letter for this application");
      if (sensitive) return unanswered("This is a declaration only you can make. Add your answer to the answer bank");
      if (kind === "custom") return unanswered("No approved answer for this question");
      return unanswered("Not in your verified profile");
    }

    // --- express it in the form's own terms ---------------------------------
    if (field.type === "select" || field.type === "radio" || field.type === "checkbox") {
      const options = field.options ?? [];
      if (field.type === "checkbox" && options.length <= 1) {
        // A single tick box: tick only on an explicit yes.
        if (YES.test(norm(answer))) return { ...base, status: "filled", value: options[0]?.value ?? "on", display: "Ticked", source };
        return field.required
          ? { ...base, status: "needs_user", reason: "A required tick box needs your explicit approval" }
          : { ...base, status: "skipped", reason: "Left unticked" };
      }
      const years = kind === "years_experience" ? Number(answer) : Number.NaN;
      const option = matchOption(options, answer) ?? (Number.isFinite(years) ? matchYearsOption(options, years) : null);
      if (!option) {
        return field.required
          ? { ...base, status: "needs_user", reason: `Your answer "${answer.slice(0, 60)}" does not match any of the available options` }
          : { ...base, status: "skipped", reason: "No option matches your answer" };
      }
      return { ...base, status: "filled", value: option.value, display: option.label, source };
    }

    if (field.type === "number") {
      const n = answer.replace(/[^0-9.]/g, "");
      if (!n) return unanswered("Needs a number");
      return { ...base, status: "filled", value: kind === "years_experience" ? String(Math.round(Number(n))) : n, display: n, source };
    }
    if (field.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(answer)) return unanswered("Needs a valid email address");
    if (field.type === "url" && !/^https?:\/\//i.test(answer)) answer = `https://${answer}`;
    if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(answer)) return unanswered("Needs a date (YYYY-MM-DD)");

    return { ...base, status: "filled", value: answer, display: answer.length > 120 ? `${answer.slice(0, 120)}…` : answer, source };
  });
}

export type Readiness = {
  ready: boolean;
  blocking: { label: string; kind: FieldKind; questionKey: string; reason: string; sensitive: boolean; options?: string[] }[];
};

export function readiness(mapped: MappedField[]): Readiness {
  const blocking = mapped
    .filter((m) => m.status === "missing" || m.status === "needs_user")
    .map((m) => ({
      label: m.field.label || m.kind,
      kind: m.kind,
      questionKey: m.questionKey,
      reason: m.reason ?? "Needs an answer",
      sensitive: m.sensitive,
      options: m.field.options?.map((o) => o.label).slice(0, 30),
    }));
  return { ready: blocking.length === 0, blocking };
}

/** What is stored for review. Values of sensitive answers are not copied into run history. */
export function summariseMapping(mapped: MappedField[]) {
  return mapped.map((m) => ({
    label: m.field.label,
    type: m.field.type,
    required: m.field.required,
    kind: m.kind,
    status: m.status,
    source: m.source ?? null,
    value: m.sensitive ? (m.status === "filled" ? "(your approved answer)" : null) : (m.display ?? null),
    reason: m.reason ?? null,
  }));
}
