import { json, wrap } from "@/lib/api";
import { cacheClear, cacheStats } from "@/lib/cache";

export const dynamic = "force-dynamic";

export const GET = wrap(async () => json(await cacheStats()));

export const DELETE = wrap(async () => {
  await cacheClear();
  return json({ ok: true });
});
