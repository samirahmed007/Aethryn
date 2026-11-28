import { json, wrap } from "@/lib/api";
import { getSettings, setSettings } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = wrap(async () => json(await getSettings()));

export const PATCH = wrap(async (req) => {
  await setSettings(await req.json());
  return json(await getSettings());
});
