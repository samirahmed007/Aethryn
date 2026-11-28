import { zaiPrice } from "./zai";

/**
 * Token pricing used for cost estimation and cost-aware routing.
 * Values are USD per 1M tokens and are intentionally conservative.
 */

export type ModelPrice = { input: number; output: number; cachedInput?: number; free?: boolean };

const P: Record<string, ModelPrice> = {
  // Z.AI / GLM
  "glm-4.7-flash": { input: 0, output: 0, free: true },
  "glm-4.5-flash": { input: 0, output: 0, free: true },
  "glm-4.6v-flash": { input: 0, output: 0, free: true },

  // OpenAI
  "gpt-5": { input: 1.25, output: 10, cachedInput: 0.125 },
  "gpt-5-mini": { input: 0.25, output: 2, cachedInput: 0.025 },
  "gpt-4.1": { input: 2, output: 8, cachedInput: 0.5 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, cachedInput: 0.1 },
  "gpt-4o": { input: 2.5, output: 10, cachedInput: 1.25 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cachedInput: 0.075 },
  o3: { input: 2, output: 8, cachedInput: 0.5 },
  "o4-mini": { input: 1.1, output: 4.4, cachedInput: 0.275 },
  "gpt-oss-20b": { input: 0.1, output: 0.4 },
  "gpt-oss-120b": { input: 0.15, output: 0.6 },

  // Anthropic
  "claude-opus-4-1": { input: 15, output: 75, cachedInput: 1.5 },
  "claude-sonnet-4-5": { input: 3, output: 15, cachedInput: 0.3 },
  "claude-haiku-4-5": { input: 1, output: 5, cachedInput: 0.1 },

  // Google
  "gemini-2.5-pro": { input: 1.25, output: 10, cachedInput: 0.31 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5, cachedInput: 0.075 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cachedInput: 0.025 },

  // DeepSeek
  "deepseek-chat": { input: 0.27, output: 1.1, cachedInput: 0.07 },
  "deepseek-reasoner": { input: 0.55, output: 2.19, cachedInput: 0.14 },

  // Groq / open models via Groq
  "llama-3.3-70b-versatile": { input: 0.59, output: 0.79 },
  "llama-3.1-8b-instant": { input: 0.05, output: 0.08 },

  // xAI
  "grok-4": { input: 3, output: 15, cachedInput: 0.75 },
  "grok-3-mini": { input: 0.3, output: 0.5 },

  // Moonshot
  "kimi-k2-0905-preview": { input: 0.6, output: 2.5 },

  // Qwen
  "qwen-max": { input: 1.6, output: 6.4 },
  "qwen-plus": { input: 0.4, output: 1.2 },
  "qwen3-coder-plus": { input: 1, output: 5 },
};

/** Rough per-model pricing for the free tiers that still bill at $0. */
const FREE_MODELS = new Set([
  "glm-4.7-flash",
  "glm-4.5-flash",
  "glm-4.6v-flash",
  "deepseek-r1:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "qwen/qwen3-coder:free",
  "google/gemini-2.0-flash-exp:free",
  "openai/gpt-oss-20b:free",
]);

/** Resolve a price by model id, including provider-prefixed ids such as `openai/gpt-4o`. */
export function priceFor(modelId: string): ModelPrice {
  const id = modelId.toLowerCase();
  if (P[id]) return P[id];
  const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  if (P[bare]) return P[bare];
  if (id.startsWith("glm-")) {
    const z = zaiPrice(bare);
    return { input: z.input, output: z.output, cachedInput: z.cachedInput, free: z.input === 0 && z.output === 0 };
  }
  if (id.endsWith(":free") || FREE_MODELS.has(id) || FREE_MODELS.has(bare)) {
    return { input: 0, output: 0, free: true };
  }
  // Unknown models are treated as free-unknown rather than charged a guess.
  return { input: 0, output: 0, free: true };
}

export function estimateCost(modelId: string, promptTokens: number, completionTokens: number): number {
  const p = priceFor(modelId);
  const inTok = (promptTokens / 1_000_000) * p.input;
  const outTok = (completionTokens / 1_000_000) * p.output;
  return Number((inTok + outTok).toFixed(6));
}

export function formatCost(usd: number): string {
  if (!usd) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function isFreeModel(modelId: string): boolean {
  return !!priceFor(modelId).free;
}

export const PRICED_MODELS = Object.keys(P);
