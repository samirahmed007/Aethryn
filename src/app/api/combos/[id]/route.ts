import { db } from "@/db";
import { combos } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

const validName = (n: string) => /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,80}$/.test(n) && !["auto", "aethryn-auto", "auto-chain"].includes(n.toLowerCase());

export const PATCH = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  const set: Record<string, unknown> = {};
  for (const k of ["description", "kind", "members", "strategy", "singleAttempt", "enabled"]) if (k in b) set[k] = b[k];
  if ("name" in b) {
    const name = String(b.name).trim();
    if (!validName(name)) return bad("Invalid model ID (letters, digits, . _ - : only).");
    const dup = (await db.select().from(combos)).some((c) => c.id !== Number(id) && c.name.toLowerCase() === name.toLowerCase());
    if (dup) return bad(`A combo named '${name}' already exists.`);
    set.name = name;
  }
  const [row] = await db.update(combos).set(set).where(eq(combos.id, Number(id))).returning();
  return row ? json(row) : bad("Not found.", 404);
});

export const DELETE = wrap<{ id: string }>(async (_r, { id }) => {
  await db.delete(combos).where(eq(combos.id, Number(id)));
  return json({ ok: true });
});
