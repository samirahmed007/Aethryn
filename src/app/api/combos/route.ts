import { db } from "@/db";
import { combos } from "@/db/schema";
import { json, bad, wrap } from "@/lib/api";
import { addLog } from "@/lib/store";

export const dynamic = "force-dynamic";

const validName = (n: string) => /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,80}$/.test(n) && !["auto", "aethryn-auto", "auto-chain"].includes(n.toLowerCase());

export const GET = wrap(async () => json(await db.select().from(combos).orderBy(combos.id)));

export const POST = wrap(async (req) => {
  const b = await req.json();
  const name = String(b.name ?? "").trim();
  if (!validName(name)) return bad("Model ID may contain letters, digits, '.', '_', '-', ':' only (no spaces) and cannot be 'auto'.");
  const exists = (await db.select().from(combos)).some((c) => c.name.toLowerCase() === name.toLowerCase());
  if (exists) return bad(`A combo named '${name}' already exists.`);
  const [row] = await db
    .insert(combos)
    .values({ name, description: b.description ?? "", kind: b.kind ?? "chat", members: b.members ?? [], strategy: b.strategy ?? "fallback", singleAttempt: !!b.singleAttempt, enabled: b.enabled ?? true })
    .returning();
  await addLog("success", "combos", `Combo model '${name}' created with ${row.members.length} member(s).`);
  return json(row);
});
