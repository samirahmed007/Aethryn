import "dotenv/config";
import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit configuration.
 *
 * The connection string comes from the environment – never from a file – so no database
 * password can ever end up in the repository. `npm run db:sync` (the inline-migration
 * generator used by the production build) does not need a database at all.
 *
 *   DATABASE_URL=postgresql://user:password@host:5432/aethryn npm run db:generate
 */
const url = process.env.DATABASE_URL;

if (!url) {
  console.warn("[drizzle] DATABASE_URL is not set – commands that touch the database will fail.");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  ...(url ? { dbCredentials: { url } } : {}),
});
