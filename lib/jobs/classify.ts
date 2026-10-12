/**
 * Works out how a job can be applied to, using only what the posting itself
 * publishes. Nothing here guesses an address: an email is either printed in
 * the listing or it does not exist as far as this app is concerned.
 */

export type AtsInfo = { provider: string; support: "supported" | "unsupported" | "unknown" };

const ATS_HOSTS: [RegExp, string, AtsInfo["support"]][] = [
  [/(^|\.)greenhouse\.io$/, "greenhouse", "supported"],
  [/(^|\.)lever\.co$/, "lever", "supported"],
  [/(^|\.)ashbyhq\.com$/, "ashby", "supported"],
  // Known platforms that need an account, a login, or actively block automation.
  [/(^|\.)myworkdayjobs\.com$/, "workday", "unsupported"],
  [/(^|\.)workday\.com$/, "workday", "unsupported"],
  [/(^|\.)icims\.com$/, "icims", "unsupported"],
  [/(^|\.)taleo\.net$/, "taleo", "unsupported"],
  [/(^|\.)successfactors\.(com|eu)$/, "successfactors", "unsupported"],
  [/(^|\.)linkedin\.com$/, "linkedin", "unsupported"],
  [/(^|\.)indeed\.com$/, "indeed", "unsupported"],
  [/(^|\.)glassdoor\.[a-z.]+$/, "glassdoor", "unsupported"],
  [/(^|\.)smartrecruiters\.com$/, "smartrecruiters", "unknown"],
  [/(^|\.)workable\.com$/, "workable", "unknown"],
  [/(^|\.)bamboohr\.com$/, "bamboohr", "unknown"],
  [/(^|\.)recruitee\.com$/, "recruitee", "unknown"],
  [/(^|\.)join\.com$/, "join", "unknown"],
  [/(^|\.)personio\.(de|com)$/, "personio", "unknown"],
  [/(^|\.)teamtailor\.com$/, "teamtailor", "unknown"],
  [/(^|\.)breezy\.hr$/, "breezy", "unknown"],
];

export function detectAts(url: string | null | undefined): AtsInfo | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const [pattern, provider, support] of ATS_HOSTS) {
      if (pattern.test(host)) return { provider, support };
    }
  } catch {
    return null;
  }
  return null;
}

export type ContactEmail = {
  email: string;
  status: "listed_in_posting" | "unverified";
  /** The sentence the address was found in, kept so a person can check it. */
  evidence: string;
};

const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;

// The posting tells candidates to apply by writing to this address.
const APPLY_INTENT =
  /\b(apply|applications?|applying|cv|c\.v\.|resume|résumé|curriculum vitae|cover letter|candidatures?|bewerbung|send (us )?your|submit your|email (us )?your|interested candidates|to be considered|share your (profile|cv|resume))\b/i;

// Wording an employer uses when writing the posting themselves and inviting replies.
// Too loose for job boards, where "reach out to ..." is usually about scams or accommodations.
const DIRECT_INTENT =
  /\b(e-?mail (me|us)\b|e-?mail\s+(at\s+|to\s+)?[a-z0-9._%+-]+@|(e-?mail|contact|apply)\s*:|reach (out|me|us)\b|contact (me|us)\b|get in touch|drop (me|us) (a|an) (line|note|e-?mail)|ping me|write to\b|interested\b|send (me|us |an? )?(a |an )?(note|e-?mail|message))/i;

// "Reach out with questions, but please don't send applications my way."
const NO_APPLICATIONS_HERE =
  /\b(don['’]?t|do not|not)\s+(send|e-?mail|submit|forward)\b[^.\n]{0,40}\b(applications?|resumes?|résumés?|cvs?)\b|\bno (applications|resumes|cvs)\b/i;

// Addresses that exist for a different purpose, or are not a person/inbox at all.
const NOT_FOR_APPLICATIONS =
  /\b(accommodat|disabilit|accessib|privacy|gdpr|data protection|dpo\b|unsubscribe|press|media (inquir|enquir|relations)|investor|support|helpdesk|customer (service|care)|sales|billing|abuse|fraud|scam|phishing|security@|legal|complian|whistleblow|report (a|any)|complaint)/i;
const BLOCKED_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|noreply|privacy|legal|abuse|security|support|press|media|sales|billing|accommodations?|accessibility|dpo|gdpr|unsubscribe)$/i;
const BLOCKED_DOMAIN = /(example\.(com|org|net)|sentry\.io|wixpress\.com|\.png|\.jpg|\.jpeg|\.gif|\.svg|\.webp)$/i;

function deobfuscate(text: string): string {
  return text
    .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
    .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
    .replace(/\s+\(at\)\s+/gi, "@");
}

/**
 * Finds a recruiting address published in a posting.
 * - "listed_in_posting": the surrounding text tells candidates to apply to it.
 * - "unverified": an address appears, but not clearly as an application route;
 *   it is shown for review and is never sent to by default.
 */
export function extractContactEmail(description: string | null | undefined, options: { directPosting?: boolean } = {}): ContactEmail | null {
  if (!description) return null;
  const text = deobfuscate(description);
  let best: ContactEmail | null = null;

  for (const match of text.matchAll(EMAIL)) {
    const email = match[0].replace(/[.,;:]+$/, "").toLowerCase();
    const [local, domain] = email.split("@");
    if (!local || !domain || BLOCKED_LOCAL.test(local) || BLOCKED_DOMAIN.test(domain)) continue;

    const index = match.index ?? 0;
    // Judge intent from the sentence the address sits in, not the whole posting.
    const start = Math.max(text.lastIndexOf("\n", index - 1), text.lastIndexOf(". ", index - 1), index - 220, 0);
    const endCandidates = [text.indexOf("\n", index), text.indexOf(". ", index + email.length), index + email.length + 160].filter(
      (n) => n > index,
    );
    const end = Math.min(...endCandidates, text.length);
    const context = text.slice(start, end).replace(/\s+/g, " ").trim();
    if (NOT_FOR_APPLICATIONS.test(context) || NO_APPLICATIONS_HERE.test(context)) continue;

    const candidate: ContactEmail = {
      email,
      status: APPLY_INTENT.test(context) || (options.directPosting && DIRECT_INTENT.test(context)) ? "listed_in_posting" : "unverified",
      evidence: context.slice(0, 300),
    };
    if (candidate.status === "listed_in_posting") return candidate;
    best ??= candidate;
  }
  return best;
}

export type ApplicationMethodInfo = {
  method: "email" | "form" | "external" | "unknown";
  applicationUrl: string | null;
  atsProvider: string | null;
  formSupport: "supported" | "unsupported" | "unknown";
  contact: ContactEmail | null;
};

/**
 * @param isAggregatorLink the URL is a redirect through a job-search site, not the employer's own form
 */
export function classifyApplication(input: {
  description: string | null;
  applicationUrl: string | null;
  isAggregatorLink?: boolean;
  directPosting?: boolean;
}): ApplicationMethodInfo {
  const contact = extractContactEmail(input.description, { directPosting: input.directPosting });
  const ats = detectAts(input.applicationUrl);
  const url = input.applicationUrl;

  // A supported application form always wins: it is the employer's stated route.
  if (url && ats?.support === "supported") {
    return { method: "form", applicationUrl: url, atsProvider: ats.provider, formSupport: "supported", contact };
  }
  if (contact?.status === "listed_in_posting") {
    return {
      method: "email",
      applicationUrl: url,
      atsProvider: ats?.provider ?? null,
      formSupport: ats?.support ?? "unknown",
      contact,
    };
  }
  if (url && ats?.support === "unsupported") {
    return { method: "external", applicationUrl: url, atsProvider: ats.provider, formSupport: "unsupported", contact };
  }
  if (url && input.isAggregatorLink) {
    return { method: "external", applicationUrl: url, atsProvider: null, formSupport: "unknown", contact };
  }
  if (url) {
    return { method: "form", applicationUrl: url, atsProvider: ats?.provider ?? null, formSupport: "unknown", contact };
  }
  return { method: "unknown", applicationUrl: null, atsProvider: null, formSupport: "unknown", contact };
}
