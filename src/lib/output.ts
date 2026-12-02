/**
 * Output token budgeting.
 *
 * This is the single most important detail for long-horizon work, and the reason Aethryn
 * used to stall after a few hundred tokens while the *same* model behaved perfectly inside
 * Claude Code, Codex or Cline.
 *
 * When a request omits `max_tokens`, an OpenAI-compatible server applies **its own default**
 * — and on free or self-hosted tiers that default is often 256, 512 or 1024 tokens. The
 * model is then cut off mid-sentence, which looks exactly like "the model stops after a few
 * lines". The professional clients all send an explicit, generous `max_tokens` on every
 * single request, which is precisely why they do not hit the ceiling.
 *
 * Aethryn therefore always states its output budget explicitly, adapts the field name to the
 * model family, and degrades gracefully when a provider refuses the value.
 */

/** The two spellings OpenAI-compatible APIs use for the output ceiling. */
export type OutputField = "max_tokens" | "max_completion_tokens";

/**
 * Model families that reject `max_tokens` and require `max_completion_tokens`
 * (the OpenAI reasoning series). Sending the old field to them is a hard 400.
 */
const REASONING_MODELS = /^(?:o1|o3|o4|gpt-5|gpt-5\.\d|gpt-oss)/i;

/** Some hosters refuse `max_completion_tokens` and only understand the classic field. */
const CLASSIC_ONLY = /^(?:deepseek|qwen|glm|kimi|grok-|llama|mistral|mixtral|command-r)/i;

/** Which field this model expects for its output ceiling. */
export function outputFieldFor(modelId: string): OutputField {
  const id = modelId.toLowerCase();
  if (REASONING_MODELS.test(id)) return "max_completion_tokens";
  if (CLASSIC_ONLY.test(id)) return "max_tokens";
  // Provider-prefixed ids such as "openai/gpt-5" or "deepseek-ai/DeepSeek-R1".
  const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  if (REASONING_MODELS.test(bare)) return "max_completion_tokens";
  return "max_tokens";
}

/** Everything Aethryn knows about a model's output ceiling. */
export type OutputBudget = {
  field: OutputField;
  tokens: number;
};

/**
 * Pick an output budget for a request.
 *
 * @param modelId     The upstream model id.
 * @param ctxLength   The model's context window in tokens (0 when unknown).
 * @param promptTokens Roughly how many tokens the conversation already occupies.
 * @param requested   An explicit ceiling requested by the caller (0 = automatic).
 */
export function resolveOutputBudget(modelId: string, ctxLength: number, promptTokens = 0, requested = 0): OutputBudget {
  const field = outputFieldFor(modelId);

  // A generous ceiling that comfortably covers a full file, a long explanation or an
  // entire small project. Free tiers honour it; paid tiers simply bill for what is used.
  const DEFAULT = 32768;
  const FLOOR = 4096;

  let tokens = requested > 0 ? requested : DEFAULT;

  if (ctxLength > 0) {
    // Never promise more than the context window can hold, and always keep head-room for
    // the prompt so the request is not rejected with "context length exceeded".
    const room = ctxLength - promptTokens - 1024;
    if (room < FLOOR) {
      // The prompt already fills the window – the caller must compact first.
      tokens = Math.max(1024, Math.min(tokens, Math.max(1024, room)));
    } else {
      tokens = Math.min(tokens, room);
    }
    tokens = Math.min(tokens, 65536);
  }

  tokens = Math.max(1024, Math.floor(tokens / 256) * 256);
  return { field, tokens };
}

/**
 * Some providers cap `max_tokens` far below what the model supports and answer with a 400
 * ("max_tokens is too large"). This halves the requested value until it fits.
 *
 * Returns `null` when the field should be dropped entirely — after a few reductions the
 * provider is asked to use its own default, which is still better than a hard failure.
 */
export function reduceOutputBudget(tokens: number): number | null {
  const next = Math.floor(tokens / 2);
  return next >= 1024 ? next : null;
}

/**
 * True when a provider rejected the output ceiling and the request can be retried with a
 * smaller (or omitted) value.
 */
export function isOutputBudgetRejection(body: string, status?: number): boolean {
  if (!status || status < 400 || status >= 500) return false;
  if (!/max[_-]?(?:completion)?[_-]?tokens?|context[_-]?length|output[_-]?length|too many tokens/i.test(body)) return false;
  // A pure "context window exceeded" error is not about the ceiling we asked for – it is about
  // the conversation being too long, which compaction handles instead.
  if (/context[_-]?(?:window|length)[^.]*exceed/i.test(body) && !/max[_-]?tokens?[^.]*(?:too large|too big|exceed|greater|max)/i.test(body)) return false;
  return true;
}

/**
 * How many code fences a text opens.
 *
 * A fence only counts when it starts a line, so a fence that was opened in an earlier part
 * of the answer and closed in this one is counted once, not twice.
 */
export function fenceCount(text: string): number {
  return (text.match(/^```/gm) ?? []).length;
}

/**
 * Whether an answer that carries on from another one stops in the middle of something.
 *
 * The code fences are counted over the **whole** answer – the earlier part and this one – so
 * a fence opened in the first part and closed in this one means the answer is complete and
 * must not be continued. Treating that as a cut-off would make the answer restart forever.
 *
 * The brackets and the last line are looked at in this part only, over a bounded window: a
 * long answer of code has an unbalanced bracket count for as long as it runs, and that says
 * nothing about whether it was cut off.
 */
export function looksTruncatedAfter(text: string, prior: string): boolean {
  const t = text.trimEnd();
  if (t.length < 120 && prior.length < 120) return false;

  // The fences of the whole answer. The boundary is handled, so a fence that starts the
  // first line of this part counts only when the earlier part ended with a line break.
  const fences =
    fenceCount(prior) + fenceCount(t) - (prior && !prior.endsWith("\n") && t.startsWith("```") ? 1 : 0);
  if (fences % 2 === 1) return true;

  // The brackets of the last part of the answer, over a bounded window.
  const window = (prior.slice(-4000) + t).trimEnd();
  const openers = (window.match(/[([{]/g) ?? []).length;
  const closers = (window.match(/[)\]}]/g) ?? []).length;
  if (openers - closers > 2) return true;

  // The last non-empty line looks like it was cut in the middle of a word or a list item.
  const last = t.split("\n").filter((l) => l.trim()).pop() ?? "";
  if (!last) return false;
  if (/[.!?)\]}`"']$/.test(last)) return false;
  if (/[:>|-]$/.test(last.trim())) return false;
  if (/[,;:]$/.test(last.trim())) return false;

  // Ends mid-sentence without terminal punctuation and the paragraph is substantial.
  if (last.trim().length > 40) return true;

  return false;
}

/**
 * Heuristic detector for output that stopped mid-sentence.
 *
 * A provider that ends a stream without a `finish_reason` of "length" may still have cut
 * the answer off. These signals catch the common cases so the engine can continue instead
 * of silently handing back half an answer.
 */
export function looksTruncated(text: string): boolean {
  const t = text.trimEnd();
  if (t.length < 120) return false;

  // An unterminated code fence is an unambiguous cut-off.
  const fences = (t.match(/^```/gm) ?? []).length;
  if (fences % 2 === 1) return true;

  // Unbalanced inline brackets at the very end of the text.
  const openers = (t.match(/[([{]/g) ?? []).length;
  const closers = (t.match(/[)\]}]/g) ?? []).length;
  if (openers - closers > 2) return true;

  // The last non-empty line looks like it was cut in the middle of a word or a list item.
  const last = t.split("\n").filter((l) => l.trim()).pop() ?? "";
  if (!last) return false;
  if (/[.!?)\]}`"']$/.test(last)) return false;
  if (/[:>|-]$/.test(last.trim())) return false;
  if (/[,;:]$/.test(last.trim())) return false;

  // Ends mid-sentence without terminal punctuation and the paragraph is substantial.
  if (last.trim().length > 40) return true;

  return false;
}
