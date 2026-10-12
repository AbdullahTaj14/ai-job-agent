import "server-only";
import { env } from "@/lib/env";
import { AnthropicProvider } from "./anthropic";
import { OpenRouterProvider } from "./openrouter";
import { LlmNotConfiguredError, type LlmProvider, type LlmTask } from "./types";

export * from "./types";

export type LlmSelection = { provider?: string | null; model?: string | null };

type ProviderFactory = (model: string) => LlmProvider;

/**
 * Provider registry. Adding a provider means implementing LlmProvider and
 * registering it here; nothing else in the codebase names a vendor or model.
 */
const providers: Record<string, ProviderFactory> = {
  anthropic: (model) => {
    if (!env.anthropicConfigured) throw new LlmNotConfiguredError();
    return new AnthropicProvider({ defaultModel: model, effort: env.llmEffort });
  },
  openrouter: (model) => {
    const apiKey = env.openrouterApiKey;
    if (!apiKey) throw new LlmNotConfiguredError("No AI provider is configured. Add OPENROUTER_API_KEY to the environment.");
    return new OpenRouterProvider({
      apiKey,
      defaultModel: model,
      effort: env.llmEffort,
      dataCollection: env.openrouterDataCollection,
    });
  },
};

export function listProviders(): string[] {
  return Object.keys(providers);
}

/** Resolution order: per-user setting, then per-task env override, then global env. */
export function resolveModel(task: LlmTask, selection?: LlmSelection): { provider: string; model: string } {
  const provider = selection?.provider || env.llmProvider;
  const model = selection?.model || env.taskModel(task) || env.llmModel;
  return { provider, model };
}

export function getLlm(task: LlmTask, selection?: LlmSelection): LlmProvider {
  const { provider, model } = resolveModel(task, selection);
  const factory = providers[provider];
  if (!factory) {
    throw new LlmNotConfiguredError(`Unknown AI provider "${provider}". Available: ${listProviders().join(", ")}.`);
  }
  return factory(model);
}

export function isLlmConfigured(): boolean {
  return env.llmConfigured;
}
