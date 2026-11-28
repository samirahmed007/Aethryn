import { db } from "@/db";
import { skills } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, bad, wrap, slug } from "@/lib/api";
import { allSkills, enabledSkills, rankSkills } from "@/lib/agent/skills";
import { getSettings, setSettings } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = wrap(async (req) => {
  const st = await getSettings();
  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  const match = url.searchParams.get("match");
  const all = await allSkills(st.disabledSkills);
  if (match) {
    return json(rankSkills(all, match, 5));
  }
  const list = q
    ? all.filter((s) => `${s.name} ${s.description} ${s.category ?? ""}`.toLowerCase().includes(q.toLowerCase()))
    : all;
  return json(list);
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  if (!b.name || !b.instructions) return bad("Name and instructions are required.");
  const id = `${slug(b.name)}-${Math.random().toString(36).slice(2, 5)}`;
  await db.insert(skills).values({ id, name: slug(b.name), description: b.description ?? "", instructions: b.instructions });
  return json({ ok: true, id });
});

export const PATCH = wrap(async (req) => {
  const b = await req.json();
  const st = await getSettings();
  if (b.builtin) {
    const set = new Set(st.disabledSkills);
    if (b.enabled) set.delete(b.id);
    else set.add(b.id);
    await setSettings({ disabledSkills: [...set] });
  } else {
    const patch: Record<string, unknown> = {};
    for (const k of ["name", "description", "instructions", "enabled"]) if (k in b) patch[k] = b[k];
    await db.update(skills).set(patch).where(eq(skills.id, b.id));
  }
  return json({ ok: true });
});

export const DELETE = wrap(async (req) => {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  await db.delete(skills).where(eq(skills.id, id));
  return json({ ok: true });
});
