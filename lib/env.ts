import "server-only";

/**
 * Central, lazy access to configuration. Everything is read at call time so
 * the worker can load .env files before the first lookup.
 */
function read(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

export const env = {
  get supabaseUrl() {
    return read("NEXT_PUBLIC_SUPABASE_URL");
  },
  get supabasePublishableKey() {
    return read("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") ?? read("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  },
  get supabaseSecretKey() {
    return read("SUPABASE_SECRET_KEY") ?? read("SUPABASE_SERVICE_ROLE_KEY");
  },
  get appUrl() {
    return (read("APP_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
  },
  get tokenEncryptionKey() {
    return read("TOKEN_ENCRYPTION_KEY");
  },
  get googleClientId() {
    return read("GOOGLE_CLIENT_ID");
  },
  get googleClientSecret() {
    return read("GOOGLE_CLIENT_SECRET");
  },
  /** Explicit choice first; otherwise whichever provider has a key, preferring Anthropic. */
  get llmProvider() {
    const chosen = read("LLM_PROVIDER")?.toLowerCase();
    if (chosen) return chosen;
    return !this.anthropicConfigured && this.openrouterApiKey ? "openrouter" : "anthropic";
  },
  get llmModel() {
    return read("LLM_MODEL") ?? (this.llmProvider === "openrouter" ? "anthropic/claude-opus-5.5" : "claude-opus-5-5");
  },
  get llmEffort() {
    return read("LLM_EFFORT") ?? "medium";
  },
  get anthropicConfigured() {
    return Boolean(read("ANTHROPIC_API_KEY") ?? read("ANTHROPIC_AUTH_TOKEN") ?? read("ANTHROPIC_PROFILE"));
  },
  get openrouterApiKey() {
    return read("OPENROUTER_API_KEY");
  },
  /** "deny" keeps prompts away from upstream providers that retain or train on them. */
  get openrouterDataCollection(): "allow" | "deny" {
    return read("OPENROUTER_DATA_COLLECTION")?.toLowerCase() === "allow" ? "allow" : "deny";
  },
  /** The variable that holds the active provider's key, for messages that tell the user what to set. */
  get llmKeyVariable() {
    return this.llmProvider === "openrouter" ? "OPENROUTER_API_KEY" : "ANTHROPIC_API_KEY";
  },
  get llmConfigured() {
    if (this.llmProvider === "anthropic") return this.anthropicConfigured;
    if (this.llmProvider === "openrouter") return Boolean(this.openrouterApiKey);
    return false;
  },
  get adzunaAppId() {
    return read("ADZUNA_APP_ID");
  },
  get adzunaAppKey() {
    return read("ADZUNA_APP_KEY");
  },
  get joobleApiKey() {
    return read("JOOBLE_API_KEY");
  },
  /** Identifies this agent to the sites it reads; a contact address is good manners. */
  get crawlerContact() {
    return read("CRAWLER_CONTACT_EMAIL");
  },
  /** Hard ceiling on Gmail sends per local day, whatever the user's own limit says. */
  get gmailDailySendCap() {
    const n = Number(read("GMAIL_DAILY_SEND_CAP") ?? "400");
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 400;
  },
  get formsDailyCap() {
    const n = Number(read("FORMS_DAILY_CAP") ?? "150");
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 150;
  },
  taskModel(task: string): string | undefined {
    return read(`LLM_MODEL_${task.toUpperCase()}`);
  },
};

export type SetupItem = {
  key: string;
  label: string;
  required: boolean;
  configured: boolean;
  variables: string[];
  purpose: string;
};

/** What is and is not configured. Never returns values, only presence. */
export function getSetupStatus(): SetupItem[] {
  return [
    {
      key: "supabase",
      label: "Supabase project",
      required: true,
      configured: Boolean(env.supabaseUrl && env.supabasePublishableKey),
      variables: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"],
      purpose: "Sign-in, database and private resume storage.",
    },
    {
      key: "supabase_secret",
      label: "Supabase secret key",
      required: true,
      configured: Boolean(env.supabaseSecretKey),
      variables: ["SUPABASE_SECRET_KEY"],
      purpose: "Lets the server and worker store tokens and run the queue. Never sent to the browser.",
    },
    {
      key: "encryption",
      label: "Token encryption key",
      required: true,
      configured: isValidEncryptionKey(env.tokenEncryptionKey),
      variables: ["TOKEN_ENCRYPTION_KEY"],
      purpose: "Encrypts Gmail OAuth tokens before they are stored (32 random bytes, base64).",
    },
    {
      key: "llm",
      label: "AI provider",
      required: true,
      configured: env.llmConfigured,
      variables: [env.llmKeyVariable],
      purpose: "Resume analysis, match explanations, email and cover-letter drafts.",
    },
    {
      key: "google",
      label: "Google OAuth client",
      required: false,
      configured: Boolean(env.googleClientId && env.googleClientSecret),
      variables: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
      purpose: "Connect Gmail to send application emails from your own account.",
    },
    {
      key: "adzuna",
      label: "Adzuna job search API",
      required: false,
      configured: Boolean(env.adzunaAppId && env.adzunaAppKey),
      variables: ["ADZUNA_APP_ID", "ADZUNA_APP_KEY"],
      purpose: "Country-level job search across North America, Europe, India and APAC.",
    },
    {
      key: "jooble",
      label: "Jooble job search API",
      required: false,
      configured: Boolean(env.joobleApiKey),
      variables: ["JOOBLE_API_KEY"],
      purpose: "Job search coverage including the GCC and Middle East.",
    },
  ];
}

export function isValidEncryptionKey(key: string | undefined): boolean {
  if (!key) return false;
  try {
    return Buffer.from(key, "base64").length === 32;
  } catch {
    return false;
  }
}

export function isCoreConfigured(): boolean {
  return Boolean(env.supabaseUrl && env.supabasePublishableKey && env.supabaseSecretKey);
}
