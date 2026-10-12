import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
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

type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

/** Models that accept the "default" server-side refusal fallback. */
function supportsDefaultFallback(model: string): boolean {
  return /^claude-(opus-5|fable-5-1|sonnet-5-5)/.test(model);
}

export type AnthropicProviderOptions = {
  defaultModel: string;
  effort?: string;
  /** Injected in tests; otherwise credentials resolve from the environment. */
  client?: Anthropic;
};

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  readonly supportsDocuments = true;
  private client: Anthropic;

  constructor(private options: AnthropicProviderOptions) {
    this.client = options.client ?? new Anthropic({ maxRetries: 3, timeout: 180_000 });
  }

  async generateObject<T>(request: GenerateObjectRequest<T>): Promise<GenerateObjectResult<T>> {
    const model = request.model ?? this.options.defaultModel;
    const effort = EFFORTS.includes(this.options.effort ?? "") ? (this.options.effort as Effort) : undefined;
    const useFallback = supportsDefaultFallback(model);

    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    if (request.document) {
      content.push({
        type: "document",
        source: {
          type: "base64",
          media_type: request.document.mediaType,
          data: request.document.data.toString("base64"),
        },
      });
    }
    content.push({ type: "text", text: request.prompt });

    // A response that fails schema validation gets one more attempt before we give up.
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.client.beta.messages.parse({
          model,
          max_tokens: request.maxOutputTokens ?? 16000,
          system: request.system,
          messages: [{ role: "user", content }],
          output_config: {
            format: betaZodOutputFormat(request.schema),
            ...(effort ? { effort } : {}),
          },
          // On a safety decline the API re-runs the request on Anthropic's
          // recommended fallback model instead of returning a refusal.
          ...(useFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        });

        if (response.stop_reason === "refusal") throw new LlmRefusalError();
        if (response.stop_reason === "max_tokens") {
          throw new LlmOutputError("The AI response was cut off before it finished.");
        }
        if (response.parsed_output == null) throw new LlmOutputError();

        // Never trust model JSON on the SDK's word alone: validate it ourselves.
        const checked = request.schema.safeParse(response.parsed_output);
        if (!checked.success) throw new LlmOutputError();
        return { object: checked.data, model: response.model, provider: this.name };
      } catch (err) {
        lastError = err;
        if (err instanceof LlmOutputError && attempt === 0) continue;
        throw toLlmError(err);
      }
    }
    throw toLlmError(lastError);
  }
}

function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new LlmNotConfiguredError("The AI provider rejected the configured credentials.");
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new LlmRateLimitError();
  }
  if (err instanceof Anthropic.BadRequestError) {
    // Anthropic reports an empty balance as a 400, not a 402.
    if (/credit balance/i.test(err.message)) {
      return new LlmError("The Anthropic account has no credits. Add credits under Plans & Billing at platform.claude.com and try again.", false);
    }
    return new LlmError("The AI provider rejected the request.", false);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new LlmError("Could not reach the AI provider.", true);
  }
  if (err instanceof Anthropic.APIError) {
    return new LlmError("The AI provider returned an error.", (err.status ?? 500) >= 500);
  }
  if (err instanceof Error && /credential|api key|apiKey|authToken/i.test(err.message)) {
    return new LlmNotConfiguredError();
  }
  return new LlmError("The AI request failed.", false);
}
