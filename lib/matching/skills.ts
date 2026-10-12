/**
 * Skill vocabulary used to read job descriptions. Each row is a canonical
 * name followed by the other spellings that mean the same thing.
 */
const ROWS: string[][] = [
  ["JavaScript", "js", "ecmascript", "es6"], ["TypeScript", "ts"], ["Python"], ["Java"], ["C#", "csharp", "c sharp"],
  ["C++", "cpp"], ["Go", "golang"], ["Rust"], ["Ruby"], ["PHP"], ["Kotlin"], ["Swift"], ["Scala"], ["Dart"], ["R"],
  ["SQL"], ["Bash", "shell scripting"], ["HTML", "html5"], ["CSS", "css3"], ["Sass", "scss"],
  ["React", "react.js", "reactjs"], ["Next.js", "nextjs", "next js"], ["Vue", "vue.js", "vuejs"], ["Nuxt", "nuxt.js"],
  ["Angular", "angularjs"], ["Svelte", "sveltekit"], ["Node.js", "nodejs", "node js", "node"], ["Express", "express.js"],
  ["NestJS", "nest.js"], ["Django"], ["Flask"], ["FastAPI"], ["Ruby on Rails", "rails"], ["Laravel"], ["Spring Boot", "spring"],
  [".NET", "dotnet", "asp.net", ".net core"], ["Tailwind CSS", "tailwind", "tailwindcss"], ["Redux"], ["GraphQL"],
  ["REST APIs", "rest api", "restful", "rest"], ["gRPC"], ["WebSockets", "websocket"], ["React Native"], ["Flutter"],
  ["PostgreSQL", "postgres", "psql"], ["MySQL"], ["MongoDB", "mongo"], ["Redis"], ["SQLite"], ["Elasticsearch", "elastic search"],
  ["DynamoDB"], ["Supabase"], ["Firebase", "firestore"], ["Prisma"], ["Kafka", "apache kafka"], ["RabbitMQ"],
  ["AWS", "amazon web services"], ["Azure", "microsoft azure"], ["Google Cloud", "gcp", "google cloud platform"],
  ["Docker", "containers"], ["Kubernetes", "k8s"], ["Terraform"], ["CI/CD", "ci cd", "continuous integration", "continuous delivery"],
  ["GitHub Actions"], ["Jenkins"], ["Git"], ["Linux"], ["Nginx"], ["Vercel"], ["Serverless", "lambda"],
  ["Machine Learning", "ml"], ["Deep Learning"], ["LLMs", "llm", "large language models", "generative ai", "genai"],
  ["OpenAI API", "openai"], ["Claude API", "anthropic"], ["LangChain"], ["RAG", "retrieval augmented generation"],
  ["Prompt Engineering"], ["PyTorch"], ["TensorFlow"], ["scikit-learn", "sklearn"], ["Pandas"], ["NumPy"],
  ["NLP", "natural language processing"], ["Computer Vision"], ["Automation", "workflow automation"], ["n8n"], ["Zapier"],
  ["Playwright"], ["Selenium"], ["Cypress"], ["Jest"], ["Vitest"], ["Pytest"], ["Unit Testing", "unit tests"],
  ["Microservices"], ["System Design"], ["Agile", "scrum"], ["Figma"], ["Stripe"], ["OAuth", "oauth2", "oauth 2.0"],
  ["Web Scraping", "scraping"], ["Data Analysis", "data analytics"], ["ETL"], ["Airflow"], ["Snowflake"], ["BigQuery"],
  ["Power BI"], ["Tableau"], ["Excel"], ["Salesforce"], ["SAP"], ["WordPress"], ["Shopify"],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const skillKey = (s: string): string => s.toLowerCase().replace(/[\s._/-]+/g, "");

type Entry = { canonical: string; pattern: RegExp };

function toPattern(variants: string[]): RegExp {
  const alternatives = variants
    .map((v) => escape(v.toLowerCase()).replace(/\\ /g, "[\\s-]?").replace(/ /g, "[\\s-]?"))
    .sort((a, b) => b.length - a.length);
  // Letters/digits/+/# on either side mean it is part of a longer word (e.g. "go" in "google").
  // A leading dot does too: the "js" in "Node.js" is not a mention of JavaScript.
  return new RegExp(`(?<![a-z0-9+#.])(?:${alternatives.join("|")})(?![a-z0-9+#])`, "i");
}

const TAXONOMY: Entry[] = ROWS.map((row) => ({ canonical: row[0], pattern: toPattern(row) }));
const canonicalByKey = new Map<string, string>();
for (const row of ROWS) for (const name of row) canonicalByKey.set(skillKey(name), row[0]);

/** Maps a skill as written on a resume to the canonical name, when it is one we know. */
export const canonicalSkill = (name: string): string => canonicalByKey.get(skillKey(name)) ?? name.trim();

// Names that are also ordinary words ("go to market", "R&D") are only trusted next to an obvious cue.
const AMBIGUOUS = new Set(["R", "Go"]);

/**
 * Skills mentioned in a text: the known vocabulary plus any extra skills the
 * candidate lists (so a niche tool on the resume is still recognised).
 */
export function findSkills(text: string, extraSkills: string[] = []): string[] {
  const found = new Set<string>();
  for (const entry of TAXONOMY) {
    if (!entry.pattern.test(text)) continue;
    if (AMBIGUOUS.has(entry.canonical)) {
      const cue = new RegExp(`(?:,|/|\\band\\b|\\bor\\b|:)\\s*${escape(entry.canonical)}(?![a-z0-9+#])|(?<![a-z0-9+#])${escape(entry.canonical)}\\s*(?:,|/|programming|language)`, "i");
      if (!cue.test(text)) continue;
    }
    found.add(entry.canonical);
  }
  for (const skill of extraSkills) {
    const canonical = canonicalSkill(skill);
    if (found.has(canonical) || canonical.length < 2) continue;
    if (toPattern([skill]).test(text)) found.add(canonical);
  }
  return [...found];
}

const PREFERRED_HEADING =
  /^\W*(nice[- ]to[- ]haves?|bonus( points)?|preferred( qualifications| skills)?|good to have|plus(es)?|desirable|would be (a )?(plus|great)|extra credit|it'?s a plus)\b.*$/i;
const REQUIRED_HEADING =
  /^\W*(requirements?|required( qualifications| skills)?|qualifications?|must[- ]haves?|what you('ll| will)? (need|bring)|what we('re| are) looking for|minimum qualifications|basic qualifications|who you are|your profile|skills( and experience)?|about you)\b.*$/i;
const ANY_HEADING = /^\W*[A-Z][^.!?]{2,60}:?\s*$/;

/** Splits a description into the part that states requirements and the part that lists nice-to-haves. */
export function splitRequirements(description: string): { required: string; preferred: string } {
  const lines = description.split("\n");
  const required: string[] = [];
  const preferred: string[] = [];
  let mode: "required" | "preferred" = "required";
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length < 70 && PREFERRED_HEADING.test(trimmed)) mode = "preferred";
    else if (trimmed.length < 70 && REQUIRED_HEADING.test(trimmed)) mode = "required";
    else if (mode === "preferred" && trimmed.length < 60 && ANY_HEADING.test(trimmed) && !trimmed.startsWith("•")) mode = "required";
    (mode === "preferred" ? preferred : required).push(line);
  }
  return { required: required.join("\n"), preferred: preferred.join("\n") };
}
