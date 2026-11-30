import type { Provider } from "./router";

/**
 * Endpoint auto-configuration.
 *
 * Media providers expose their models under very different conventions, but the OpenAI-compatible
 * ones all follow the same shape. This module derives the conventional paths for a provider so
 * the Media Studio can post to the right URL without the operator having to type it, and so the
 * "Auto-configure endpoints" button in the provider editor has something meaningful to apply.
 */

export type EndpointSuggestion = {
  chatPath?: string;
  modelsPath?: string;
  imagePath?: string;
  videoPath?: string;
};

/** Adapters that post to a URL-built endpoint rather than a REST path. */
const PASSTHROUGH_ADAPTERS = new Set(["pollinations", "fal", "replicate"]);

/** Paths that only make sense on an OpenAI-compatible JSON API. */
const OPENAI_SHAPE = /\/v\d+(?:beta)?(?:\/openai)?\/?$|\/openai\/?$/i;

/**
 * Derive the conventional endpoint paths for a provider.
 *
 * The result only contains entries that are missing or empty on the provider, unless
 * `force` is set – the operator's own configuration is never silently overwritten.
 */
export function suggestEndpoints(
  p: Partial<Pick<Provider, "baseUrl" | "chatPath" | "modelsPath" | "imagePath" | "videoPath" | "imageAdapter" | "videoAdapter">>,
  force = false,
): EndpointSuggestion {
  const out: EndpointSuggestion = {};
  const base = (p.baseUrl ?? "").trim();
  if (!base) return out;

  const openaiShaped = OPENAI_SHAPE.test(base) || /\/v1$/.test(base);
  const imgAdapter = p.imageAdapter ?? "";
  const vidAdapter = p.videoAdapter ?? "";

  const set = (k: keyof EndpointSuggestion, v: string) => {
    if (!v) return;
    if (force || !p[k]) out[k] = v;
  };

  // -- Chat + model listing ------------------------------------------------
  // Every OpenAI-compatible host serves its catalogue at /models.
  if (openaiShaped || imgAdapter === "openai" || vidAdapter === "openai") {
    set("chatPath", "/chat/completions");
    set("modelsPath", "/models");
  }

  // -- Image ---------------------------------------------------------------
  if (imgAdapter === "openai") {
    set("imagePath", "/images/generations");
  } else if (imgAdapter === "gemini") {
    // Gemini's native image model is reached through :generateContent, so the path is a
    // template rather than a static segment.
    set("imagePath", "/models/{{model}}:generateContent");
  } else if (imgAdapter === "cloudflare") {
    set("imagePath", "/run/{{model}}");
  } else if (imgAdapter === "genericleak" || imgAdapter === "sdxl") {
    set("imagePath", "/sdapi/v1/txt2img");
  }

  // -- Video ---------------------------------------------------------------
  if (vidAdapter === "openai") {
    set("videoPath", "/videos");
  } else if (vidAdapter === "google") {
    set("videoPath", "/models/{{model}}:predictLongRunning");
  }

  return out;
}

/** A human readable summary of what auto-configuration would change. */
export function describeEndpointChanges(current: Record<string, unknown>, next: EndpointSuggestion): string[] {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(next)) {
    if (!v) continue;
    const before = current[k];
    lines.push(before ? `${k}: "${before}" → "${v}"` : `${k}: (empty) → "${v}"`);
  }
  return lines;
}
