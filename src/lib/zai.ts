/**
 * Z.AI (Zhipu / GLM) integration.
 *
 * Z.AI exposes several independent surfaces, all of them OpenAI- or Anthropic-shaped:
 *
 *  | Surface                | Base URL                                | Auth                |
 *  |------------------------|-----------------------------------------|---------------------|
 *  | Standard API           | `https://api.z.ai/api/paas/v4`          | Standard API key    |
 *  | GLM Coding Plan        | `https://api.z.ai/api/coding/paas/v4`   | Coding Plan key     |
 *  | Anthropic Messages     | `https://api.z.ai/api/anthropic`        | either key          |
 *  | OpenAI Responses       | `https://api.z.ai/api/v1`                | either key          |
 *
 * Two models are **free forever** on the standard API (no credits required, not a trial):
 * `GLM-4.7-Flash` and `GLM-4.5-Flash`. They are the backbone of Aethryn's free tier.
 *
 * This module centralises everything Z.AI-specific so the router, the agent and the UI all
 * agree on model ids, capabilities, pricing and request shaping.
 */

export const ZAI_BASE = "https://api.z.ai/api/paas/v4";
export const ZAI_CODING_BASE = "https://api.z.ai/api/coding/paas/v4";
export const ZAI_ANTHROPIC_BASE = "https://api.z.ai/api/anthropic";
export const ZAI_RESPONSES_BASE = "https://api.z.ai/api/v1";
export const ZAI_KEY_URL = "https://z.ai/manage-apikey/apikey-list";
export const ZAI_CODING_KEY_URL = "https://z.ai/subscribe";

export type ZaiModel = {
  id: string;
  name: string;
  /** Marketing / display label */
  label: string;
  /** true = usable with zero balance, forever */
  free: boolean;
  reasoning: boolean;
  vision: boolean;
  tools: boolean;
  context: number;
  maxOutput: number;
  /** Available on the GLM Coding Plan surface */
  coding: boolean;
  /** Rolling release candidate / preview */
  preview?: boolean;
};

/**
 * The Z.AI model line-up. `free` is authoritative from Z.AI's published pricing page:
 * GLM-4.7-Flash and GLM-4.5-Flash are Free for input, cached input and output.
 */
export const ZAI_MODELS: ZaiModel[] = [
  { id: "glm-5.3", name: "GLM-5.3", label: "GLM-5.3 · flagship · 1M context", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash", label: "GLM-5.3-Flash · fast & cheap", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-5.3-flashx", name: "GLM-5.3-FlashX", label: "GLM-5.3-FlashX", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-5.2", name: "GLM-5.2", label: "GLM-5.2", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-5.1", name: "GLM-5.1", label: "GLM-5.1", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-5", name: "GLM-5", label: "GLM-5", free: false, reasoning: true, vision: false, tools: true, context: 1_048_576, maxOutput: 131_072, coding: true },
  { id: "glm-4.7-flash", name: "GLM-4.7-Flash", label: "GLM-4.7-Flash · free forever", free: true, reasoning: true, vision: false, tools: true, context: 200_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.7-flashx", name: "GLM-4.7-FlashX", label: "GLM-4.7-FlashX", free: false, reasoning: true, vision: false, tools: true, context: 200_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.7", name: "GLM-4.7", label: "GLM-4.7 · flagship", free: false, reasoning: true, vision: false, tools: true, context: 200_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.6", name: "GLM-4.6", label: "GLM-4.6", free: false, reasoning: true, vision: false, tools: true, context: 200_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.5", name: "GLM-4.5", label: "GLM-4.5", free: false, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.5-x", name: "GLM-4.5-X", label: "GLM-4.5-X", free: false, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.5-air", name: "GLM-4.5-Air", label: "GLM-4.5-Air", free: false, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: false },
  { id: "glm-4.5-airx", name: "GLM-4.5-AirX", label: "GLM-4.5-AirX", free: false, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: false },
  { id: "glm-4.5-flash", name: "GLM-4.5-Flash", label: "GLM-4.5-Flash · free forever", free: true, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.5-flashx", name: "GLM-4.5-FlashX", label: "GLM-4.5-FlashX", free: false, reasoning: true, vision: false, tools: true, context: 128_000, maxOutput: 128_000, coding: true },
  { id: "glm-4.5v", name: "GLM-4.5V", label: "GLM-4.5V · vision", free: false, reasoning: true, vision: true, tools: true, context: 64_000, maxOutput: 16_384, coding: false },
  { id: "glm-4.6v", name: "GLM-4.6V", label: "GLM-4.6V · vision", free: false, reasoning: true, vision: true, tools: true, context: 64_000, maxOutput: 16_384, coding: false },
  { id: "glm-4.6v-flash", name: "GLM-4.6V-Flash", label: "GLM-4.6V-Flash · vision · free forever", free: true, reasoning: true, vision: true, tools: true, context: 64_000, maxOutput: 16_384, coding: false },
  { id: "glm-4.32b-0414-128k", name: "GLM-4-32B-0414-128K", label: "GLM-4-32B · cheap", free: false, reasoning: false, vision: false, tools: true, context: 128_000, maxOutput: 16_384, coding: false },
  { id: "cogview-4", name: "CogView-4", label: "CogView-4 · image", free: false, reasoning: false, vision: false, tools: false, context: 8_192, maxOutput: 0, coding: false },
  { id: "cogview-3-flash", name: "CogView-3-Flash", label: "CogView-3-Flash · image", free: false, reasoning: false, vision: false, tools: false, context: 8_192, maxOutput: 0, coding: false },
];

export const ZAI_FREE_MODELS = ZAI_MODELS.filter((m) => m.free);
export const ZAI_CODING_MODELS = ZAI_MODELS.filter((m) => m.coding);
export const zaiModel = (id: string) => ZAI_MODELS.find((m) => m.id === id.toLowerCase());

/** USD per 1M tokens. `free` models are genuinely free forever, so they cost 0. */
export type ZaiPrice = { input: number; output: number; cachedInput?: number };
export const ZAI_PRICES: Record<string, ZaiPrice> = {
  // -- Free forever (no credits required, no card needed) --
  "glm-4.7-flash": { input: 0, output: 0, cachedInput: 0 },
  "glm-4.5-flash": { input: 0, output: 0, cachedInput: 0 },
  "glm-4.6v-flash": { input: 0, output: 0, cachedInput: 0 },
  // -- Paid (USD per 1M tokens) --
  "glm-5.3": { input: 1.4, output: 4.4, cachedInput: 0.26 },
  "glm-5.3-flash": { input: 0.15, output: 0.5, cachedInput: 0.03 },
  "glm-5.3-flashx": { input: 0.37, output: 1.25, cachedInput: 0.075 },
  "glm-5.2": { input: 1.4, output: 4.4, cachedInput: 0.26 },
  "glm-5.1": { input: 1.4, output: 4.4, cachedInput: 0.26 },
  "glm-5": { input: 1.0, output: 3.2, cachedInput: 0.2 },
  "glm-4.7-flashx": { input: 0.07, output: 0.4, cachedInput: 0.01 },
  "glm-4.7": { input: 0.6, output: 2.2, cachedInput: 0.11 },
  "glm-4.6": { input: 0.6, output: 2.2, cachedInput: 0.11 },
  "glm-4.5": { input: 0.6, output: 2.2, cachedInput: 0.11 },
  "glm-4.5-x": { input: 2.2, output: 8.9, cachedInput: 0.45 },
  "glm-4.5-air": { input: 0.2, output: 1.1, cachedInput: 0.03 },
  "glm-4.5-airx": { input: 1.1, output: 4.5, cachedInput: 0.22 },
  "glm-4.5-flashx": { input: 0.07, output: 0.4, cachedInput: 0.01 },
  "glm-4.5v": { input: 0.6, output: 2.2 },
  "glm-4.6v": { input: 0.3, output: 0.9, cachedInput: 0.05 },
  "glm-4.32b-0414-128k": { input: 0.1, output: 0.1 },
  "cogview-4": { input: 0, output: 0 },
  "cogview-3-flash": { input: 0, output: 0 },
};

export function zaiPrice(id: string): ZaiPrice {
  return ZAI_PRICES[id.toLowerCase()] ?? { input: 0, output: 0 };
}

/**
 * Z.AI exposes a "thinking" trace in `reasoning_content` and understands a `thinking` object
 * in the request body. Aethryn enables it for the GLM reasoning models.
 */
export function zaiThinkingParams(enabled: boolean): Record<string, unknown> {
  return enabled ? { thinking: { type: "enabled" } } : {};
}

/**
 * Z.AI returns HTTP 429 with a `code` of `1113` / `1302` for "concurrency limit" and
 * `2002` for "quota exhausted". These are soft failures worth retrying after a pause.
 */
export function isZaiSoftLimit(body: string): boolean {
  return /"code"\s*:\s*(1113|1302|2002|429)/.test(body) || /rate.?limit|too many requests|concurrency/i.test(body);
}

/** The Z.AI web-search tool can be enabled server-side for grounded answers. */
export function zaiWebSearchTool(enabled: boolean): Record<string, unknown>[] {
  return enabled ? [{ type: "web_search", enabled: true }] : [];
}
