import { db } from "@/db";
import { providers } from "@/db/schema";
import { json, bad, wrap, slug } from "@/lib/api";
import { addLog } from "@/lib/store";

export const dynamic = "force-dynamic";

export const POST = wrap(async (req) => {
  const b = await req.json();
  if (!b.name || !b.baseUrl) return bad("Name and base URL are required.");
  const id = `${slug(b.name)}-${Math.random().toString(36).slice(2, 6)}`;
  const [row] = await db
    .insert(providers)
    .values({
      id,
      name: String(b.name),
      category: "custom",
      description: b.description ?? "",
      website: b.website ?? "",
      baseUrl: String(b.baseUrl).trim(),
      apiKey: b.apiKey ?? "",
      requiresKey: b.requiresKey ?? !!b.apiKey,
      authType: b.authType ?? (b.apiKey ? "bearer" : "none"),
      authHeader: b.authHeader ?? "Authorization",
      authPrefix: b.authPrefix ?? "Bearer ",
      headers: b.headers ?? {},
      chatPath: b.chatPath ?? "/chat/completions",
      modelsPath: b.modelsPath ?? "/models",
      imagePath: b.imagePath ?? "/images/generations",
      videoPath: b.videoPath ?? "",
      imageAdapter: b.imageAdapter ?? "none",
      videoAdapter: b.videoAdapter ?? "none",
      params: b.params ?? {},
      adapterConfig: b.adapterConfig ?? {},
      timeoutSec: Number(b.timeoutSec) || 120,
      retries: b.retries ?? 1,
      singleAttempt: !!b.singleAttempt,
      enabled: b.enabled ?? true,
      priority: Number(b.priority) || 90,
      notes: b.notes ?? "",
    })
    .returning();
  await addLog("success", "providers", `Custom provider '${row.name}' created.`);
  return json(row);
});
