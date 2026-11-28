import { authGateway, oaiError, keyAllowsModel, recordKeyUsage } from "@/lib/auth";
import { runChat, RouterError, targetLabel } from "@/lib/router";
import { ensureSeed, recordRequest, addLog, getSettings } from "@/lib/store";
import { cacheGet, cacheSet, cacheKeyFor } from "@/lib/cache";
import { estimateCost } from "@/lib/pricing";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  await ensureSeed();
  const a = await authGateway(req);
  if (!a.ok) return a.response;
  const t0 = Date.now();
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return oaiError(400, "Request body must be valid JSON.");
  }
  const requested = String(body.model ?? "auto");
  const stream = !!body.stream;
  const hasImages = JSON.stringify(body.messages ?? "").includes('"image_url"');

  if (!keyAllowsModel(a, requested)) {
    await recordRequest({ endpoint: "/v1/chat/completions", requestedModel: requested, ok: false, status: 403, error: "Model not permitted for this API key.", latencyMs: Date.now() - t0, keyName: a.keyName });
    return oaiError(403, `This API key is not permitted to use model '${requested}'.`, "invalid_request_error");
  }

  // Response cache – exact request hash, no tools/images, non-streaming only.
  const st = await getSettings();
  const cacheOn = st.cacheEnabled;
  const hash = cacheOn && !stream ? cacheKeyFor(requested, body) : null;
  if (hash) {
    const hit = await cacheGet(hash);
    if (hit) {
      const j = { ...hit.body };
      if (j && typeof j === "object") {
        j.model = requested;
        j.aethryn = { cached: true, provider: "cache", model: hit.model, cost: estimateCost(hit.model, hit.promptTokens, hit.completionTokens) };
      }
      await recordRequest({ endpoint: "/v1/chat/completions", requestedModel: requested, provider: "cache", model: hit.model, ok: true, latencyMs: Date.now() - t0, promptTokens: hit.promptTokens, completionTokens: hit.completionTokens, keyName: a.keyName });
      if (a.keyId !== undefined) await recordKeyUsage(a.keyId, 0, 0);
      return Response.json(j, {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store, no-transform",
          "x-aethryn-cache": "HIT",
          "x-aethryn-provider": "cache",
          "x-aethryn-model": hit.model,
          "x-aethryn-cost": estimateCost(hit.model, hit.promptTokens, hit.completionTokens).toFixed(6),
        },
      });
    }
  }

  try {
    const { res, target } = await runChat(requested, body, {
      stream,
      signal: req.signal,
      source: "gateway",
      needs: { vision: hasImages },
      thinking: st.thinkingMode,
    });
    const lab = targetLabel(target);

    if (!stream) {
      const text = await res.text();
      let j: any = null;
      try {
        j = JSON.parse(text);
      } catch {
        /* not JSON – pass through verbatim */
      }
      const enriched = j && typeof j === "object" && !j.error;
      const promptTokens = j?.usage?.prompt_tokens ?? 0;
      const completionTokens = j?.usage?.completion_tokens ?? 0;
      const cost = estimateCost(lab.model, promptTokens, completionTokens);
      if (enriched) {
        j.model = requested;
        j.aethryn = { provider: lab.providerName, model: lab.model, cost };
        if (hash) await cacheSet(hash, j, lab.model, promptTokens, completionTokens, { enabled: true, ttlSec: st.cacheTtlSec, freeOnly: false, maxEntries: 500 });
      }
      await recordRequest({ endpoint: "/v1/chat/completions", requestedModel: requested, provider: lab.providerName, model: lab.model, ok: true, latencyMs: Date.now() - t0, promptTokens, completionTokens, keyName: a.keyName });
      if (a.keyId !== undefined) await recordKeyUsage(a.keyId, promptTokens, completionTokens);
      // Serialise the enriched object when we could parse it, otherwise pass the upstream body
      // through verbatim (some providers answer with a non-JSON payload).
      const payload = enriched ? JSON.stringify(j) : text;
      return new Response(payload, {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store, no-transform",
          "x-accel-buffering": "no",
          "x-aethryn-provider": lab.providerName,
          "x-aethryn-model": lab.model,
          "x-aethryn-cost": cost.toFixed(6),
          "x-aethryn-cache": hash ? "MISS" : "BYPASS",
        },
      });
    }

    await recordRequest({ endpoint: "/v1/chat/completions", requestedModel: requested, provider: lab.providerName, model: lab.model, ok: true, latencyMs: Date.now() - t0, keyName: a.keyName });
    return new Response(res.body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
        "x-aethryn-provider": lab.providerName,
        "x-aethryn-model": lab.model,
        "x-aethryn-cache": "BYPASS",
      },
    });
  } catch (e) {
    const re = e as RouterError;
    void recordRequest({ endpoint: "/v1/chat/completions", requestedModel: requested, ok: false, status: re.status ?? 502, error: re.message, latencyMs: Date.now() - t0, keyName: a.keyName });
    if (!(e instanceof RouterError)) await addLog("error", "gateway", `chat/completions crashed: ${(e as Error).message}`);
    return oaiError(re.status ?? 502, re.message, "upstream_error", { failures: re.failures?.map((f) => ({ provider: f.providerName, model: f.model, kind: f.kind, reason: f.reason })) });
  }
}
