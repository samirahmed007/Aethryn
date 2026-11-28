import { db } from "@/db";
import { providers, models, combos } from "@/db/schema";
import { getSettings } from "@/lib/store";
import { json, wrap } from "@/lib/api";
import { WS_ROOT } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export const GET = wrap(async () => {
  const [ps, ms, cs, settings] = await Promise.all([
    db.select().from(providers).orderBy(providers.priority),
    db.select().from(models).orderBy(models.id),
    db.select().from(combos).orderBy(combos.id),
    getSettings(),
  ]);
  return json({ providers: ps, models: ms, combos: cs, settings, workspaceRoot: WS_ROOT });
});
