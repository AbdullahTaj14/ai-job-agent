import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import { z } from "zod";
import {
  LlmError,
  LlmNotConfiguredError,
  LlmOutputError,
  LlmRateLimitError,
  LlmRefusalError,
  type GenerateObjectRequest,
  type GenerateObjectResult,
  type LlmProvider,
} from "./types";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const MODELS_ENDPOINT = "https://openrouter.ai/api/v1/models";
const TIMEOUT_MS = 180_000;
const TRANSIENT_ATTEMPTS = 3;
const MAX_RETRY_WAIT_MS = 20_000;
const CAPABILITY_TTL_MS = 6 * 3600_000;
/** Ceiling on max_tokens once room for reasoning is added on top of the output. */
const MAX_TOTAL_TOKENS = 64_000;

/**
 * OpenRouter gives reasoning a share of max_tokens (20%, 50%, 80%), so the
 * limit is scaled up to leave the requested output budget intact.
 */
const REASONING: Record<string, { effort: "low" | "medium" | "high"; scale: number }> = {
  low: { effort: "low", scale: 1.25 },
  medium: { effort: "medium", scale: 2 },
  high: { effort: "high", scale: 5 },
  xhigh: { effort: "high", scale: 5 },
  max: { effort: "high", scale: 5 },
};

/** What a model's hosts accept, from OpenRouter's public listing. */
export type ModelCapabilities = {
  /** JSON constrained to a schema (response_format: json_schema). */
  structuredOutputs: boolean;
  /** Valid JSON without a schema (response_format: json_object). */
  jsonMode: boolean;
  reasoning: boolean;
  /** PDF input read by the model itself. */
  files: boolean;
  maxOutputTokens: number | null;
};

export type OpenRouterProviderOptions = {
  apiKey: string;
  defaultModel: string;
  /** low | medium | high; anything else (for example "none") sends no reasoning setting. */
  effort?: string;
  /** "deny" routes only to upstream providers that do not retain or train on prompts. */
  dataCollection?: "allow" | "deny";
  /** Injected in tests. */
  fetch?: typeof fetch;
  retryDelayMs?: number;
  /** Skips the capability lookup. */
  capabilities?: ModelCapabilities;
};

type ChatResponse = {
  model?: string;
  error?: { code?: number | string; message?: string };
  choices?: {
    finish_reason?: string | null;
    error?: { code?: number | string; message?: string };
    message?: { content?: unknown; refusal?: string | null };
  }[];
};

type Message = { role: "system" | "user" | "assistant"; content: unknown };

/** A reply that arrived but is not usable; kept so the model can be shown what was wrong with it. */
class InvalidReply extends LlmOutputError {
  constructor(
    public readonly raw: string,
    public readonly problem: string,
  ) {
    super();
  }
}

const capabilityCache = new Map<string, { at: number; value: ModelCapabilities }>();

export class OpenRouterProvider implements LlmProvider {
  readonly name = "openrouter";
  // Whether a given model can read a PDF is only known per model; see generateObject.
  readonly supportsDocuments = true;
  private fetchImpl: typeof fetch;

  constructor(private options: OpenRouterProviderOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async generateObject<T>(request: GenerateObjectRequest<T>): Promise<GenerateObjectResult<T>> {
    const model = request.model ?? this.options.defaultModel;
    if (!model.includes("/")) {
      throw new LlmNotConfiguredError(
        `"${model}" is not an OpenRouter model id. OpenRouter ids include the vendor, for example "anthropic/claude-opus-5.5".`,
      );
    }
    const capabilities = this.options.capabilities ?? (await this.lookUp(model));
    if (request.document && !capabilities.files) {
      throw new LlmError(
        `The model ${model} cannot read PDF files, so it cannot analyse a scanned resume. Upload a PDF with selectable text, a DOCX or a TXT file, or choose a model that accepts files.`,
        false,
      );
    }

    const body = this.buildBody(request, model, capabilities);
    const messages = body.messages as Message[];

    // A reply that fails validation gets one more attempt, told what was wrong with it.
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.send(JSON.stringify(body), model);
        return { object: readObject(response, request), model: response.model ?? model, provider: this.name };
      } catch (err) {
        if (!(err instanceof LlmOutputError) || attempt > 0) throw err;
        if (err instanceof InvalidReply) {
          body.messages = [
            ...messages,
            { role: "assistant", content: err.raw },
            { role: "user", content: `That reply cannot be used: ${err.problem} Send the complete corrected JSON object and nothing else.` },
          ];
        }
      }
    }
  }

  private buildBody<T>(request: GenerateObjectRequest<T>, model: string, capabilities: ModelCapabilities): Record<string, unknown> {
    const schema = toStrictSchema(request.schema);
    const reasoning = capabilities.reasoning ? REASONING[this.options.effort ?? ""] : undefined;
    const outputTokens = request.maxOutputTokens ?? 16000;
    const wanted = reasoning ? Math.min(Math.ceil(outputTokens * reasoning.scale), Math.max(MAX_TOTAL_TOKENS, outputTokens)) : outputTokens;
    const maxTokens = Math.min(wanted, capabilities.maxOutputTokens ?? wanted);

    const userContent = request.document
      ? [
          {
            type: "file",
            file: {
              filename: "document.pdf",
              file_data: `data:${request.document.mediaType};base64,${request.document.data.toString("base64")}`,
            },
          },
          { type: "text", text: request.prompt },
        ]
      : request.prompt;

    // Models without schema-constrained output are given the schema as an
    // instruction instead. Either way the reply is validated before it is used.
    const enforced = capabilities.structuredOutputs;
    const system = enforced ? request.system : `${request.system}\n\n${schemaInstruction(schema)}`;
    const responseFormat = enforced
      ? { type: "json_schema", json_schema: { name: `${request.task}_result`, strict: true, schema } }
      : capabilities.jsonMode
        ? { type: "json_object" }
        : undefined;

    return {
      model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userContent },
      ],
      ...(responseFormat ? { response_format: responseFormat } : {}),
      provider: {
        // Without this OpenRouter may route to a host that ignores the schema.
        ...(enforced ? { require_parameters: true } : {}),
        data_collection: this.options.dataCollection ?? "deny",
      },
      ...(reasoning ? { reasoning: { effort: reasoning.effort, exclude: true } } : {}),
      // "native" hands the PDF to the model itself. The default would fall back
      // to a separate OCR service, which is one more party reading the resume.
      ...(request.document ? { plugins: [{ id: "file-parser", pdf: { engine: "native" } }] } : {}),
    };
  }

  /** What this model's hosts support. Public data, cached for a few hours. */
  private async lookUp(model: string): Promise<ModelCapabilities> {
    const cached = capabilityCache.get(model);
    if (cached && Date.now() - cached.at < CAPABILITY_TTL_MS) return cached.value;

    let res: Response;
    try {
      res = await this.fetchImpl(`${MODELS_ENDPOINT}/${model}/endpoints`, { signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new LlmError("Could not reach OpenRouter.", true);
    }
    if (res.status === 404) {
      throw new LlmNotConfiguredError(`OpenRouter has no model called "${model}". Check the id at openrouter.ai/models.`);
    }
    const json = (await res.json().catch(() => null)) as {
      data?: {
        architecture?: { input_modalities?: string[] };
        endpoints?: { supported_parameters?: string[]; max_completion_tokens?: number | null }[];
      };
    } | null;
    const endpoints = json?.data?.endpoints;
    if (!res.ok || !endpoints) throw new LlmError("OpenRouter did not describe this model. Try again shortly.", true);
    if (endpoints.length === 0) throw new LlmError(`No provider is currently serving ${model} on OpenRouter.`, true);

    const supports = (parameter: string) => endpoints.some((e) => e.supported_parameters?.includes(parameter));
    const limits = endpoints.map((e) => e.max_completion_tokens).filter((n): n is number => typeof n === "number" && n > 0);
    const value: ModelCapabilities = {
      structuredOutputs: supports("structured_outputs"),
      jsonMode: supports("response_format"),
      reasoning: supports("reasoning"),
      files: json.data?.architecture?.input_modalities?.includes("file") ?? false,
      maxOutputTokens: limits.length ? Math.max(...limits) : null,
    };
    capabilityCache.set(model, { at: Date.now(), value });
    return value;
  }

  /** One request, repeated only for failures that are known not to have produced output. */
  private async send(body: string, model: string): Promise<ChatResponse> {
    let lastError: LlmError = new LlmError("The AI request failed.", false);
    let wait = 0;
    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(wait);

      let res: Response;
      try {
        res = await this.fetchImpl(ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.options.apiKey}`, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        lastError = new LlmError("Could not reach OpenRouter.", true);
        wait = (this.options.retryDelayMs ?? 1000) * 3 ** attempt;
        continue;
      }

      const json = (await res.json().catch(() => null)) as ChatResponse | null;
      // OpenRouter reports failures that happen after generation starts with HTTP 200.
      const failure = json?.error ?? json?.choices?.[0]?.error;
      if (res.ok && json && !failure) return json;

      const status = res.ok ? Number(failure?.code) || 502 : res.status;
      lastError = toLlmError(status, failure?.message?.replaceAll(this.options.apiKey, "[key]"), model);
      if (!lastError.retryable) throw lastError;
      const retryAfter = Number(res.headers.get("retry-after"));
      wait = Math.min(retryAfter > 0 ? retryAfter * 1000 : (this.options.retryDelayMs ?? 1000) * 3 ** attempt, MAX_RETRY_WAIT_MS);
    }
    throw lastError;
  }
}

function readObject<T>(response: ChatResponse, request: GenerateObjectRequest<T>): T {
  const choice = response.choices?.[0];
  if (!choice) throw new LlmOutputError();
  if (choice.message?.refusal || choice.finish_reason === "content_filter") throw new LlmRefusalError();
  if (choice.finish_reason === "length") {
    throw new LlmOutputError("The AI response was cut off before it finished.");
  }

  const content = choice.message?.content;
  const text = Array.isArray(content)
    ? content.map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text : "")).join("")
    : content;
  if (typeof text !== "string" || text.trim() === "") throw new LlmOutputError();

  let parsed: unknown;
  try {
    parsed = parseJsonReply(text);
  } catch {
    throw new InvalidReply(text, "it is not a single valid JSON object.");
  }
  // Neither "strict" nor an instruction is a guarantee: validate the JSON ourselves.
  const checked = request.schema.safeParse(parsed);
  if (!checked.success) {
    const issues = checked.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new InvalidReply(text, `it does not match the schema (${issues.join("; ")}).`);
  }
  return checked.data;
}

/** Models that are only instructed to return JSON often fence it or add a sentence around it. */
function parseJsonReply(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("no JSON object");
    return JSON.parse(candidate.slice(start, end + 1));
  }
}

function schemaInstruction(schema: Record<string, unknown>): string {
  return `Reply with one JSON object and nothing else: no explanation and no Markdown code fence. It must match this JSON Schema exactly. Every listed property is required, no other properties are allowed, and enum values must be copied exactly.\n${JSON.stringify(schema)}`;
}

/**
 * Claude is the usual upstream model, so the schema gets the same treatment the
 * Anthropic SDK applies: closed objects, and constraints the API rejects (number
 * ranges, string lengths) moved into descriptions. Zod still enforces them on
 * the way back.
 */
function toStrictSchema(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = { ...z.toJSONSchema(schema) } as Record<string, unknown>;
  delete jsonSchema.$schema;
  return transformJSONSchema(jsonSchema as Parameters<typeof transformJSONSchema>[0]) as Record<string, unknown>;
}

function toLlmError(status: number, detail: string | undefined, model: string): LlmError {
  const reason = describe(detail);
  switch (status) {
    case 401:
      return new LlmNotConfiguredError("OpenRouter rejected the API key (OPENROUTER_API_KEY).");
    case 402:
      return new LlmError("The OpenRouter account has run out of credits. Add credits at openrouter.ai and try again.", false);
    case 403:
      return new LlmError(`OpenRouter blocked the request${reason}`, false);
    case 404:
      if (/data policy/i.test(detail ?? "")) {
        return new LlmError(
          `${model} is only offered by hosts that may keep or train on what you send. To use it anyway, set OPENROUTER_DATA_COLLECTION=allow (and allow such hosts at openrouter.ai/settings/privacy); otherwise choose another model.`,
          false,
        );
      }
      return new LlmError(`OpenRouter has no endpoint for this model that fits the request${reason}`, false);
    case 429:
      return new LlmRateLimitError(
        model.endsWith(":free")
          ? "This free model is rate limited right now. Free models on OpenRouter share a small pool; wait a minute and try again, or choose another model."
          : "OpenRouter is rate limiting requests. Try again shortly.",
      );
    case 408:
      return new LlmError("The AI request timed out.", true);
    default:
      if (status >= 500) return new LlmError(`OpenRouter or the model provider is unavailable${reason}`, true);
      return new LlmError(`OpenRouter rejected the request${reason}`, false);
  }
}

/** OpenRouter's own explanation, shortened. Flagged prompt text is in `metadata`, which is never read. */
function describe(detail: string | undefined): string {
  const text = (detail ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return text ? `: ${text.replace(/\.$/, "")}.` : ".";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
