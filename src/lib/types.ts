import type { providers, models, combos, mediaItems, apiKeys, chats, skills } from "@/db/schema";
import type { Settings } from "@/lib/store";

export type P = typeof providers.$inferSelect;
export type M = typeof models.$inferSelect;
export type C = typeof combos.$inferSelect;
export type MediaItem = typeof mediaItems.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
export type Chat = typeof chats.$inferSelect;
export type SkillRow = typeof skills.$inferSelect;
export type AppSettings = Settings;
export const mkey = (m: { providerId: string; modelId: string }) => `${m.providerId}::${m.modelId}`;
