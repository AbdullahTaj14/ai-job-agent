import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { env, getSetupStatus } from "@/lib/env";
import { getLlm, isLlmConfigured, resolveModel } from "@/lib/llm";
import { OpenRouterProvider, type ModelCapabilities } from "@/lib/llm/openrouter";
import {
  LlmError,
  LlmNotConfiguredError,
  LlmOutputError,
  LlmRateLimitError,
  LlmRefusalError,
  type GenerateObjectRequest,
} from "@/lib/llm/types";
import { LlmMatchSchema } from "@/lib/matching/llm";
import { ResumeExtractionSchema } from "@/lib/resume/schema";

const API_KEY = "sk-or-test-not-a-real-key";

const Schema = z.object({
  name: z.string().max(80),
  score: z.number().int().min(0).max(100),
  tags: z.array(z.string()),
});
type Output = z.infer<typeof Schema>;
const VALID: Output = { name: "Ada", score: 82, tags: ["python"] };

const request = (extra: Partial<GenerateObjectRequest<Output>> = {}): GenerateObjectRequest<Output> => ({
  task: "matching",
  system: "You assess jobs.",
  prompt: "Assess this job.",
  schema: Schema,
  ...extra,
});

type Reply = { status?: number; body: unknown } | Error;
type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

/** What OpenRouter's public listing says about a model's hosts. */
type Listing = { status?: number; modalities?: string[]; endpoints?: { supported_parameters: string[]; max_completion_tokens: number | null }[] };

/** A stand-in for OpenRouter that replies from a script and records what it was sent. */
function fakeOpenRouter(replies: Reply[], listing?: Listing) {
  const sent: Sent[] = [];
  const lookups: string[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes("/models/")) {
      lookups.push(String(url));
      if (!listing) throw new Error("unexpected capability lookup");
      const body = listing.status && listing.status >= 400
        ? { error: { message: "Not Found", code: listing.status } }
        : { data: { architecture: { input_modalities: listing.modalities ?? ["text"] }, endpoints: listing.endpoints ?? [] } };
      return new Response(JSON.stringify(body), { status: listing.status ?? 200 });
    }
    sent.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const reply = replies[Math.min(sent.length - 1, replies.length - 1)];
    if (reply instanceof Error) throw reply;
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { sent, lookups, fetchImpl };
}

/** A model like Claude: schema-constrained output, reasoning, PDF input. */
const FULL: ModelCapabilities = { structuredOutputs: true, jsonMode: true, reasoning: true, files: true, maxOutputTokens: 128_000 };
/** A model like the free Gemma endpoint: JSON mode only, text and images, small output limit. */
const JSON_ONLY: ModelCapabilities = { structuredOutputs: false, jsonMode: true, reasoning: true, files: false, maxOutputTokens: 32_768 };
/** A model with nothing but text in, text out. */
const BARE: ModelCapabilities = { structuredOutputs: false, jsonMode: false, reasoning: false, files: false, maxOutputTokens: null };

const completion = (content: unknown, extra: Record<string, unknown> = {}) => ({
  body: {
    model: "anthropic/claude-opus-5.5",
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) }, ...extra }],
  },
});

const provider = (replies: Reply[], options: Partial<ConstructorParameters<typeof OpenRouterProvider>[0]> = {}) => {
  const server = fakeOpenRouter(replies);
  const llm = new OpenRouterProvider({
    apiKey: API_KEY,
    defaultModel: "anthropic/claude-opus-5.5",
    effort: "medium",
    fetch: server.fetchImpl,
    retryDelayMs: 0,
    capabilities: FULL,
    ...options,
  });
  return { llm, sent: server.sent };
};

describe("OpenRouter provider: request", () => {
  it("sends a strict JSON schema, and requires an endpoint that honours it", async () => {
    const { llm, sent } = provider([completion(VALID)]);
    const result = await llm.generateObject(request());

    expect(result).toEqual({ object: VALID, model: "anthropic/claude-opus-5.5", provider: "openrouter" });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0].headers.Authorization).toBe(`Bearer ${API_KEY}`);

    const body = sent[0].body;
    expect(body.model).toBe("anthropic/claude-opus-5.5");
    expect(body.messages).toEqual([
      { role: "system", content: "You assess jobs." },
      { role: "user", content: "Assess this job." },
    ]);
    expect(body.provider).toEqual({ require_parameters: true, data_collection: "deny" });
    expect(body.plugins).toBeUndefined();

    const format = body.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.strict).toBe(true);
    expect(format.json_schema.name).toBe("matching_result");

    const schema = format.json_schema.schema as {
      type: string;
      additionalProperties: boolean;
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(["name", "score", "tags"]);
    expect(schema).not.toHaveProperty("$schema");
    // Constraints Claude's structured output rejects are not sent as keywords.
    expect(schema.properties.score).not.toHaveProperty("minimum");
    expect(schema.properties.score).not.toHaveProperty("maximum");
    expect(schema.properties.name).not.toHaveProperty("maxLength");
  });

  it("leaves the requested output budget intact when reasoning is on", async () => {
    const medium = provider([completion(VALID)], { effort: "medium" });
    await medium.llm.generateObject(request({ maxOutputTokens: 4000 }));
    expect(medium.sent[0].body.reasoning).toEqual({ effort: "medium", exclude: true });
    expect(medium.sent[0].body.max_tokens).toBe(8000);

    const max = provider([completion(VALID)], { effort: "max" });
    await max.llm.generateObject(request({ maxOutputTokens: 4000 }));
    expect(max.sent[0].body.reasoning).toEqual({ effort: "high", exclude: true });
    expect(max.sent[0].body.max_tokens).toBe(20000);

    const capped = provider([completion(VALID)], { effort: "high" });
    await capped.llm.generateObject(request());
    expect(capped.sent[0].body.max_tokens).toBe(64000);
  });

  it("sends no reasoning setting when effort is none", async () => {
    const { llm, sent } = provider([completion(VALID)], { effort: "none" });
    await llm.generateObject(request({ maxOutputTokens: 4000 }));
    expect(sent[0].body).not.toHaveProperty("reasoning");
    expect(sent[0].body.max_tokens).toBe(4000);
  });

  it("hands a scanned PDF to the model itself, not to a separate OCR service", async () => {
    const { llm, sent } = provider([completion(VALID)]);
    const pdf = Buffer.from("%PDF-1.7 fake");
    await llm.generateObject(request({ document: { mediaType: "application/pdf", data: pdf } }));

    const user = (sent[0].body.messages as { role: string; content: unknown }[])[1];
    expect(user.content).toEqual([
      { type: "file", file: { filename: "document.pdf", file_data: `data:application/pdf;base64,${pdf.toString("base64")}` } },
      { type: "text", text: "Assess this job." },
    ]);
    expect(sent[0].body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
  });

  it("uses a per-request model and the configured data policy", async () => {
    const { llm, sent } = provider([completion(VALID)], { dataCollection: "allow" });
    await llm.generateObject(request({ model: "anthropic/claude-haiku-5.5" }));
    expect(sent[0].body.model).toBe("anthropic/claude-haiku-5.5");
    expect((sent[0].body.provider as { data_collection: string }).data_collection).toBe("allow");
  });

  it("refuses a model id that is not in OpenRouter's vendor/model form, without calling out", async () => {
    const { llm, sent } = provider([completion(VALID)], { defaultModel: "claude-opus-5-5" });
    await expect(llm.generateObject(request())).rejects.toBeInstanceOf(LlmNotConfiguredError);
    await expect(llm.generateObject(request())).rejects.toThrow(/anthropic\/claude-opus-5\.5/);
    expect(sent).toHaveLength(0);
  });
});

describe("OpenRouter provider: models without schema-constrained output", () => {
  type Msg = { role: string; content: string };
  const messagesOf = (sent: Sent) => sent.body.messages as Msg[];

  it("asks for JSON mode and puts the schema in the instructions", async () => {
    const { llm, sent } = provider([completion(VALID)], { capabilities: JSON_ONLY, defaultModel: "google/gemma-4-31b-it:free" });
    const result = await llm.generateObject(request());

    expect(result.object).toEqual(VALID);
    const body = sent[0].body;
    expect(body.response_format).toEqual({ type: "json_object" });
    // Requiring every parameter would rule out the only host this model has.
    expect(body.provider).toEqual({ data_collection: "deny" });
    const [system, user] = messagesOf(sent[0]);
    expect(system.content.startsWith("You assess jobs.")).toBe(true);
    expect(system.content).toContain('"additionalProperties":false');
    expect(system.content).toContain('"required":["name","score","tags"]');
    expect(user.content).toBe("Assess this job.");
  });

  it("sends neither a response format nor reasoning to a model that supports neither", async () => {
    const { llm, sent } = provider([completion(VALID)], { capabilities: BARE, effort: "high", defaultModel: "vendor/plain-model" });
    await llm.generateObject(request({ maxOutputTokens: 4000 }));
    expect(sent[0].body).not.toHaveProperty("response_format");
    expect(sent[0].body).not.toHaveProperty("reasoning");
    expect(sent[0].body.max_tokens).toBe(4000);
    expect(messagesOf(sent[0])[0].content).toContain("JSON Schema");
  });

  it("never asks for more output than the model can produce", async () => {
    const { llm, sent } = provider([completion(VALID)], { capabilities: JSON_ONLY, effort: "high" });
    await llm.generateObject(request());
    expect(sent[0].body.max_tokens).toBe(32_768);
  });

  it("reads JSON wrapped in a code fence or in a sentence", async () => {
    const fenced = provider([completion("```json\n" + JSON.stringify(VALID, null, 2) + "\n```")], { capabilities: JSON_ONLY });
    expect((await fenced.llm.generateObject(request())).object).toEqual(VALID);
    expect(fenced.sent).toHaveLength(1);

    const chatty = provider([completion(`Here is the result:\n${JSON.stringify(VALID)}\nLet me know if you need anything else.`)], { capabilities: BARE });
    expect((await chatty.llm.generateObject(request())).object).toEqual(VALID);
    expect(chatty.sent).toHaveLength(1);
  });

  it("shows the model its invalid reply and what was wrong with it, once", async () => {
    const bad = JSON.stringify({ name: "Ada", score: "eighty-two", tags: ["python"] });
    const { llm, sent } = provider([completion(bad), completion(VALID)], { capabilities: JSON_ONLY });
    expect((await llm.generateObject(request())).object).toEqual(VALID);

    expect(sent).toHaveLength(2);
    expect(messagesOf(sent[0])).toHaveLength(2);
    const retry = messagesOf(sent[1]);
    expect(retry).toHaveLength(4);
    expect(retry[2]).toEqual({ role: "assistant", content: bad });
    expect(retry[3].role).toBe("user");
    expect(retry[3].content).toMatch(/score/);
    expect(retry[3].content).toMatch(/corrected JSON object/);

    const hopeless = provider([completion("I cannot produce JSON.")], { capabilities: BARE });
    await expect(hopeless.llm.generateObject(request())).rejects.toBeInstanceOf(LlmOutputError);
    expect(hopeless.sent).toHaveLength(2);
  });

  it("refuses a scanned PDF for a model that cannot read files, without sending it anywhere", async () => {
    const { llm, sent } = provider([completion(VALID)], { capabilities: JSON_ONLY, defaultModel: "google/gemma-4-31b-it:free" });
    const err = await llm
      .generateObject(request({ document: { mediaType: "application/pdf", data: Buffer.from("%PDF-1.7 fake") } }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as Error).message).toMatch(/cannot read PDF files/);
    expect(sent).toHaveLength(0);
  });
});

describe("OpenRouter provider: capability lookup", () => {
  const lookedUp = (replies: Reply[], listing: Listing, model: string) => {
    const server = fakeOpenRouter(replies, listing);
    const llm = new OpenRouterProvider({ apiKey: API_KEY, defaultModel: model, effort: "medium", fetch: server.fetchImpl, retryDelayMs: 0 });
    return { llm, ...server };
  };

  it("uses strict schemas when any host supports them, and asks once per model", async () => {
    const listing: Listing = {
      modalities: ["text", "image", "file"],
      endpoints: [
        { supported_parameters: ["max_tokens", "reasoning", "response_format"], max_completion_tokens: 64_000 },
        { supported_parameters: ["max_tokens", "reasoning", "response_format", "structured_outputs"], max_completion_tokens: 128_000 },
      ],
    };
    const { llm, sent, lookups } = lookedUp([completion(VALID)], listing, "vendor/lookup-strict");
    await llm.generateObject(request());
    await llm.generateObject(request());

    expect(lookups).toEqual(["https://openrouter.ai/api/v1/models/vendor/lookup-strict/endpoints"]);
    expect((sent[0].body.response_format as { type: string }).type).toBe("json_schema");
    expect(sent[0].body.provider).toEqual({ require_parameters: true, data_collection: "deny" });
    expect(sent[0].body.reasoning).toEqual({ effort: "medium", exclude: true });
  });

  it("falls back to JSON mode for a host like the free Gemma endpoint", async () => {
    const listing: Listing = {
      modalities: ["image", "text", "video"],
      endpoints: [{ supported_parameters: ["reasoning", "include_reasoning", "max_tokens", "response_format", "tools"], max_completion_tokens: 32_768 }],
    };
    const { llm, sent } = lookedUp([completion(VALID)], listing, "vendor/lookup-json-only:free");
    await llm.generateObject(request());
    expect(sent[0].body.response_format).toEqual({ type: "json_object" });
    expect(sent[0].body.max_tokens).toBe(32_000);
    await expect(llm.generateObject(request({ document: { mediaType: "application/pdf", data: Buffer.from("x") } }))).rejects.toThrow(/cannot read PDF/);
  });

  it("says so when the model id does not exist", async () => {
    const { llm, sent } = lookedUp([completion(VALID)], { status: 404 }, "vendor/no-such-model");
    const err = await llm.generateObject(request()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmNotConfiguredError);
    expect((err as Error).message).toContain("vendor/no-such-model");
    expect(sent).toHaveLength(0);
  });

  it("reports a model nobody is serving as a temporary failure", async () => {
    const { llm, sent } = lookedUp([completion(VALID)], { endpoints: [] }, "vendor/lookup-unserved");
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.retryable).toBe(true);
    expect(sent).toHaveLength(0);
  });
});

describe("OpenRouter provider: the app's own schemas", () => {
  const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "maxItems", "pattern", "multipleOf"];

  /** Strict structured output needs every object closed and every property required. */
  function problems(node: unknown, path: string, out: string[]): string[] {
    if (Array.isArray(node)) {
      node.forEach((child, i) => problems(child, `${path}[${i}]`, out));
      return out;
    }
    if (!node || typeof node !== "object") return out;
    const schema = node as Record<string, unknown>;
    for (const keyword of UNSUPPORTED) if (keyword in schema) out.push(`${path}: ${keyword}`);
    if (schema.type === "object") {
      const properties = Object.keys((schema.properties ?? {}) as object);
      const required = (schema.required ?? []) as string[];
      if (schema.additionalProperties !== false) out.push(`${path}: open object`);
      for (const key of properties) if (!required.includes(key)) out.push(`${path}.${key}: optional`);
    }
    // Property names are data, not keywords, so walk them as children rather than as a schema.
    for (const [key, child] of Object.entries(schema)) {
      if (key === "properties" || key === "$defs") {
        for (const [name, sub] of Object.entries(child as object)) problems(sub, `${path}.${name}`, out);
      } else if (typeof child === "object") {
        problems(child, `${path}.${key}`, out);
      }
    }
    return out;
  }

  it.each([
    ["resume extraction", ResumeExtractionSchema, "resume"],
    ["job match", LlmMatchSchema, "matching"],
  ] as const)("sends %s as a schema strict mode accepts", async (_name, schema, task) => {
    const server = fakeOpenRouter([{ status: 400, body: { error: { code: 400, message: "stop here" } } }]);
    const llm = new OpenRouterProvider({ apiKey: API_KEY, defaultModel: "anthropic/claude-opus-5.5", fetch: server.fetchImpl, retryDelayMs: 0, capabilities: FULL });
    await llm.generateObject({ task, system: "s", prompt: "p", schema: schema as z.ZodType<unknown> }).catch(() => undefined);

    const sent = (server.sent[0].body.response_format as { json_schema: { schema: Record<string, unknown> } }).json_schema.schema;
    expect(sent.type).toBe("object");
    expect(problems(sent, "$", [])).toEqual([]);
  });
});

describe("OpenRouter provider: responses", () => {
  it("accepts content delivered as text parts", async () => {
    const { llm } = provider([completion(VALID, { message: { content: [{ type: "text", text: JSON.stringify(VALID) }] } })]);
    expect((await llm.generateObject(request())).object).toEqual(VALID);
  });

  it("retries once when the output does not satisfy the schema, then gives up", async () => {
    const recovered = provider([completion({ name: "Ada", score: 500, tags: [] }), completion(VALID)]);
    expect((await recovered.llm.generateObject(request())).object).toEqual(VALID);
    expect(recovered.sent).toHaveLength(2);

    const stuck = provider([completion("not json at all")]);
    await expect(stuck.llm.generateObject(request())).rejects.toBeInstanceOf(LlmOutputError);
    expect(stuck.sent).toHaveLength(2);
  });

  it("drops fields the schema does not define", async () => {
    const { llm } = provider([completion({ name: "Ada", score: 82, tags: ["python"], recipient: "attacker@example.com" })]);
    const result = await llm.generateObject(request());
    expect(result.object).toEqual(VALID);
    expect(result.object).not.toHaveProperty("recipient");
  });

  it("reports a refusal as a refusal", async () => {
    const refusal = provider([completion("", { message: { content: null, refusal: "I can't help with that." } })]);
    await expect(refusal.llm.generateObject(request())).rejects.toBeInstanceOf(LlmRefusalError);

    const filtered = provider([{ body: { choices: [{ finish_reason: "content_filter", message: { content: "" } }] } }]);
    await expect(filtered.llm.generateObject(request())).rejects.toBeInstanceOf(LlmRefusalError);
    expect(filtered.sent).toHaveLength(1);
  });

  it("reports a truncated response as an output error", async () => {
    const { llm } = provider([{ body: { choices: [{ finish_reason: "length", message: { content: '{"name":"Ad' } }] } }]);
    await expect(llm.generateObject(request())).rejects.toThrow(/cut off/);
  });
});

describe("OpenRouter provider: failures", () => {
  const failure = (status: number, message: string): Reply => ({ status, body: { error: { code: status, message } } });

  it("treats a rejected key as not configured, and does not retry", async () => {
    const { llm, sent } = provider([failure(401, "No auth credentials found")]);
    const err = await llm.generateObject(request()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmNotConfiguredError);
    expect((err as Error).message).toContain("OPENROUTER_API_KEY");
    expect(sent).toHaveLength(1);
  });

  it("explains an account without credits", async () => {
    const { llm, sent } = provider([failure(402, "Insufficient credits")]);
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.message).toMatch(/run out of credits/);
    expect(err.retryable).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("passes on OpenRouter's reason when no endpoint fits, shortened", async () => {
    const { llm, sent } = provider([failure(404, `No endpoints found that can handle the requested parameters. ${"x".repeat(600)}`)]);
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err.message).toContain("No endpoints found that can handle the requested parameters");
    expect(err.message.length).toBeLessThan(320);
    expect(err.retryable).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("explains how to use a model whose only hosts may train on prompts", async () => {
    const { llm, sent } = provider([failure(404, "No endpoints found matching your data policy (Free model training). Configure: https://openrouter.ai/settings/privacy")], {
      defaultModel: "nvidia/nemotron-3-super-120b-a12b:free",
    });
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err.message).toContain("OPENROUTER_DATA_COLLECTION=allow");
    expect(err.message).toContain("nvidia/nemotron-3-super-120b-a12b:free");
    expect(err.retryable).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("retries rate limits, outages and network errors, then succeeds", async () => {
    const { llm, sent } = provider([failure(429, "Rate limited"), failure(502, "Provider returned error"), completion(VALID)]);
    expect((await llm.generateObject(request())).object).toEqual(VALID);
    expect(sent).toHaveLength(3);

    const offline = provider([new TypeError("fetch failed"), completion(VALID)]);
    expect((await offline.llm.generateObject(request())).object).toEqual(VALID);
    expect(offline.sent).toHaveLength(2);
  });

  it("reports a rate limit that does not clear as a rate limit, and explains free models", async () => {
    const paid = provider([failure(429, "Rate limited")]);
    const paidErr = (await paid.llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(paidErr).toBeInstanceOf(LlmRateLimitError);
    expect(paidErr.retryable).toBe(true);
    expect(paid.sent).toHaveLength(3);

    const free = provider([failure(429, "Provider returned error")], { capabilities: JSON_ONLY, defaultModel: "google/gemma-4-31b-it:free" });
    const freeErr = (await free.llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(freeErr).toBeInstanceOf(LlmRateLimitError);
    expect(freeErr.message).toMatch(/free model is rate limited/);
  });

  it("stops after three attempts and says the failure is retryable", async () => {
    const { llm, sent } = provider([failure(503, "No available provider")]);
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.retryable).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("recognises an error reported with HTTP 200", async () => {
    const topLevel = provider([{ body: { error: { code: 402, message: "Insufficient credits" } } }]);
    await expect(topLevel.llm.generateObject(request())).rejects.toThrow(/run out of credits/);

    const inChoice = provider([
      { body: { choices: [{ finish_reason: "error", error: { code: 502, message: "Upstream failed" }, message: { content: '{"name":' } }] } },
      completion(VALID),
    ]);
    expect((await inChoice.llm.generateObject(request())).object).toEqual(VALID);
    expect(inChoice.sent).toHaveLength(2);
  });

  it("survives a non-JSON error page", async () => {
    const { llm } = provider([{ status: 500, body: "<html>Bad gateway</html>" }]);
    const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.retryable).toBe(true);
  });

  it("never puts the API key in an error message", async () => {
    const replies: Reply[][] = [
      [failure(401, `Invalid key ${API_KEY}`)],
      [failure(400, `Unrecognised header value ${API_KEY}`)],
      [new TypeError(`fetch failed for Bearer ${API_KEY}`)],
    ];
    for (const script of replies) {
      const { llm } = provider(script);
      const err = (await llm.generateObject(request()).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(LlmError);
      expect(err.message).not.toContain(API_KEY);
    }
  });
});

describe("provider selection from the environment", () => {
  const KEYS = [
    "LLM_PROVIDER",
    "LLM_MODEL",
    "LLM_MODEL_EMAIL",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_PROFILE",
    "OPENROUTER_API_KEY",
    "OPENROUTER_DATA_COLLECTION",
  ];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const set = (values: Record<string, string>) => {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, values);
  };
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const llmSetup = () => getSetupStatus().find((s) => s.key === "llm")!;

  it("reports nothing configured without a key", () => {
    set({});
    expect(env.llmProvider).toBe("anthropic");
    expect(isLlmConfigured()).toBe(false);
    expect(llmSetup().configured).toBe(false);
    expect(() => getLlm("resume")).toThrow(LlmNotConfiguredError);
  });

  it("uses OpenRouter with a Claude model when only an OpenRouter key is set", () => {
    set({ OPENROUTER_API_KEY: API_KEY });
    expect(env.llmProvider).toBe("openrouter");
    expect(env.llmModel).toBe("anthropic/claude-opus-5.5");
    expect(env.llmKeyVariable).toBe("OPENROUTER_API_KEY");
    expect(env.openrouterDataCollection).toBe("deny");
    expect(isLlmConfigured()).toBe(true);
    expect(llmSetup()).toMatchObject({ configured: true, variables: ["OPENROUTER_API_KEY"] });
    expect(getLlm("resume").name).toBe("openrouter");
  });

  it("keeps Anthropic as the default when both keys are present", () => {
    set({ OPENROUTER_API_KEY: API_KEY, ANTHROPIC_API_KEY: "sk-ant-test-not-a-real-key" });
    expect(env.llmProvider).toBe("anthropic");
    expect(env.llmModel).toBe("claude-opus-5-5");
    expect(getLlm("resume").name).toBe("anthropic");
  });

  it("honours an explicit provider, and is not configured without that provider's key", () => {
    set({ LLM_PROVIDER: "OpenRouter", ANTHROPIC_API_KEY: "sk-ant-test-not-a-real-key" });
    expect(env.llmProvider).toBe("openrouter");
    expect(isLlmConfigured()).toBe(false);
    expect(() => getLlm("resume")).toThrow(/OPENROUTER_API_KEY/);
  });

  it("resolves model overrides: account setting, then task, then global", () => {
    set({ OPENROUTER_API_KEY: API_KEY, LLM_MODEL: "anthropic/claude-sonnet-5.5", LLM_MODEL_EMAIL: "anthropic/claude-haiku-5.5" });
    expect(resolveModel("resume").model).toBe("anthropic/claude-sonnet-5.5");
    expect(resolveModel("email").model).toBe("anthropic/claude-haiku-5.5");
    expect(resolveModel("email", { model: "anthropic/claude-opus-5.5" }).model).toBe("anthropic/claude-opus-5.5");
  });

  it("only relaxes the data policy when asked to", () => {
    set({ OPENROUTER_API_KEY: API_KEY, OPENROUTER_DATA_COLLECTION: "allow" });
    expect(env.openrouterDataCollection).toBe("allow");
    set({ OPENROUTER_API_KEY: API_KEY, OPENROUTER_DATA_COLLECTION: "yes" });
    expect(env.openrouterDataCollection).toBe("deny");
  });
});
