import { json, bad, wrap } from "@/lib/api";
import { completeText } from "@/lib/router";
import { getSettings } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = wrap(async (req) => {
  const { task, text, model, kind } = await req.json();
  if (!text) return bad("Text is required.");
  const st = await getSettings();
  const m = model || (st.defaultModel !== "auto" ? st.defaultModel : "auto");
  if (task === "title") {
    const r = await completeText(m, [
      { role: "system", content: "Create a concise 3-6 word title for this conversation. Reply with ONLY the title, no quotes or punctuation at the end." },
      { role: "user", content: String(text).slice(0, 2000) },
    ], { maxTokens: 40, source: "title" });
    return json({ text: r.text.replace(/^["'\s]+|["'.\s]+$/g, "").slice(0, 80), model: r.target.modelId });
  }
  if (task === "enhance") {
    const sys =
      kind === "video"
        ? "You are an expert video prompt engineer. Rewrite the user's idea into one vivid cinematic prompt (subject, action, setting, camera movement, lighting, lens, mood, style, pacing) in 60-120 words. Output ONLY the prompt."
        : "You are an expert image prompt engineer. Rewrite the user's idea into one rich, detailed prompt (subject, composition, lighting, colour palette, lens/medium, style, mood, quality keywords) in 50-100 words. Output ONLY the prompt.";
    const r = await completeText(m, [{ role: "system", content: sys }, { role: "user", content: String(text).slice(0, 2000) }], { source: "enhance", temperature: 0.8 });
    return json({ text: r.text.replace(/^["']|["']$/g, ""), model: r.target.modelId });
  }
  return bad("Unknown task.");
});
