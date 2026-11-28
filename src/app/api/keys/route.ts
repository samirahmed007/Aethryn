import { db } from "@/db";
import { apiKeys } from "@/db/schema";
import { json, wrap } from "@/lib/api";
import { newKey, addLog } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = wrap(async () => json(await db.select().from(apiKeys).orderBy(apiKeys.id)));

export const POST = wrap(async (req) => {
  const b = await req.json().catch(() => ({}));
  const [row] = await db.insert(apiKeys).values({ name: String(b.name || "New key"), key: newKey() }).returning();
  await addLog("success", "keys", `API key '${row.name}' generated.`);
  return json(row);
});
