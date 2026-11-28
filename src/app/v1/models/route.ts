import { db } from "@/db";
import { providers, models, combos } from "@/db/schema";
import { authGateway } from "@/lib/auth";
import { ensureSeed } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  await ensureSeed();
  const a = await authGateway(req, req.headers.get("anthropic-version") ? "anthropic" : "openai");
  if (!a.ok) return a.response;
  const [ps, ms, cs] = await Promise.all([db.select().from(providers), db.select().from(models), db.select().from(combos)]);
  const pm = new Map(ps.filter((p) => p.enabled).map((p) => [p.id, p]));
  const created = Math.floor(Date.now() / 1000);
  const data = [
    { id: "auto", object: "model", created, owned_by: "aethryn", type: "model", display_name: "Auto fallback chain" },
    ...cs.filter((c) => c.enabled).map((c) => ({ id: c.name, object: "model", created, owned_by: "aethryn-combo", type: "model", display_name: c.name, kind: c.kind })),
    ...ms.filter((m) => m.enabled && pm.has(m.providerId)).map((m) => ({ id: `${m.providerId}/${m.modelId}`, object: "model", created, owned_by: pm.get(m.providerId)!.name, type: "model", display_name: m.name || m.modelId, kind: m.type })),
  ];
  return Response.json({ object: "list", data, has_more: false, first_id: data[0]?.id, last_id: data[data.length - 1]?.id });
}
