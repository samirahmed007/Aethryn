import { authGateway, anthropicError } from "@/lib/auth";
import { runChat, RouterError, targetLabel, estimateTokens } from "@/lib/router";
import { anthropicToOpenAI, openAIToAnthropic, anthropicStream } from "@/lib/anthropic";
import { ensureSeed, recordRequest, addLog } from "@/lib/store";
import { estimateCost } from "@/lib/pricing";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

// Anthropic Messages API – lets Claude Code / Claude Desktop / Cline etc. use any routed model.
export async function POST(req: Request) {
  await ensureSeed();
  const a = await authGateway(req, "anthropic");
  if (!a.ok) return a.response;
  const t0 = Date.now();
  let body: Record<string, any>;
  try {
    body = await req.json();
  } catch {
    return anthropicError(400, "Request body must be valid JSON.", "invalid_request_error");
  }
  const requested = String(body.model ?? "auto");
  const oa = anthropicToOpenAI(body);
  // `__aethrynThinking` is an internal hint set by the adapter – never forwarded upstream.
  const thinking = !!(oa as Record<string, unknown>).__aethrynThinking;
  delete (oa as Record<string, unknown>).__aethrynThinking;
  const inTok = estimateTokens(JSON.stringify(oa.messages));
  const stream = !!body.stream;
  const hasImages = JSON.stringify(oa.messages).includes('"image_url"');
  try {
    const { res, target } = await runChat(requested, oa, { stream, signal: req.signal, source: "gateway", needs: { vision: hasImages, tools: !!oa.tools }, thinking });
    const lab = targetLabel(target);
    const headers = { "x-aethryn-provider": lab.providerName, "x-aethryn-model": lab.model, "cache-control": "no-store, no-transform", "x-accel-buffering": "no" };
    if (stream) {
      const s = anthropicStream(res, requested, inTok, ({ out }) => void recordRequest({ endpoint: "/v1/messages", requestedModel: requested, provider: lab.providerName, model: lab.model, ok: true, latencyMs: Date.now() - t0, promptTokens: inTok, completionTokens: out, keyName: a.keyName }));
      return new Response(s, { headers: { ...headers, "content-type": "text/event-stream; charset=utf-8" } });
    }
    const j = await res.json();
    const out = openAIToAnthropic(j, requested);
    const cost = estimateCost(lab.model, out.usage.input_tokens, out.usage.output_tokens);
    void recordRequest({ endpoint: "/v1/messages", requestedModel: requested, provider: lab.providerName, model: lab.model, ok: true, latencyMs: Date.now() - t0, promptTokens: out.usage.input_tokens, completionTokens: out.usage.output_tokens, keyName: a.keyName });
    return Response.json(out, { headers: { ...headers, "x-aethryn-cost": cost.toFixed(6) } });
  } catch (e) {
    const re = e as RouterError;
    void recordRequest({ endpoint: "/v1/messages", requestedModel: requested, ok: false, status: re.status ?? 502, error: re.message, latencyMs: Date.now() - t0, keyName: a.keyName });
    if (!(e instanceof RouterError)) await addLog("error", "gateway", `messages crashed: ${(e as Error).message}`);
    const type = re.status === 429 ? "rate_limit_error" : re.status === 404 ? "not_found_error" : re.status === 413 ? "request_too_large" : "api_error";
    return anthropicError(re.status ?? 502, re.message, type);
  }
}
