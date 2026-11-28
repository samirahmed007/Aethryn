import { drizzle as drizzleNodePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import * as schema from "./schema";

/**
 * Aethryn speaks Postgres everywhere. Two drivers are supported:
 *
 *  - **node-postgres** – used whenever `DATABASE_URL` is present (Postgres, Neon, Supabase,
 *    Railway, Vercel Postgres, …). This is the production path.
 *  - **PGlite** – a genuine Postgres compiled to WASM that runs *inside* the Node process.
 *    Zero-configuration fallback so the app boots on a clean machine (and in CI) with no
 *    database server installed.
 *
 * Both drivers share the exact same Drizzle schema and SQL dialect, so no query in the
 * codebase needs to know which one is active.
 */

export type Db = NodePgDatabase<typeof schema>;

const PG_URL = (process.env.DATABASE_URL ?? "").trim();
export const DRIVER = (PG_URL ? "postgres" : "pglite") as "postgres" | "pglite";
export const IS_SERVERLESS = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const IS_BUILD = process.env.NEXT_PHASE === "phase-production-build" || process.env.NEXT_PHASE === "phase-export";

const g = globalThis as typeof globalThis & {
  __aethrynDb?: Db;
  __aethrynMigrated?: Promise<void>;
};

/* ------------------------------------------------------------------ */
/*  Driver instantiation                                                */
/* ------------------------------------------------------------------ */

async function createPostgres(): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString: PG_URL,
    // Keep the pool small on serverless so we never exhaust the provider's connection limit.
    max: IS_SERVERLESS ? 3 : 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ssl: /sslmode=no-verify/i.test(PG_URL) ? { rejectUnauthorized: false } : undefined,
  });
  pool.on("error", (e) => {
    // A dead idle socket must never crash the serverless runtime.
    console.error("[db] idle client error:", (e as Error)?.message);
  });
  return drizzleNodePg(pool, { schema }) as unknown as Db;
}

async function createPglite(): Promise<Db> {
  const [{ PGlite }, { drizzle }] = await Promise.all([import("@electric-sql/pglite"), import("drizzle-orm/pglite")]);
  const fs = await import("node:fs");
  const path = await import("node:path");

  let dir: string | undefined;
  if (!IS_SERVERLESS && !IS_BUILD) {
    dir = path.resolve(process.cwd(), process.env.AETHRYN_DATA_DIR || "./data", "pglite");
    fs.mkdirSync(dir, { recursive: true });
  } else if (IS_SERVERLESS) {
    console.warn(
      "[db] No DATABASE_URL set on a serverless host – using an in-memory database. " +
        "Data will NOT persist between invocations. Set DATABASE_URL (Neon / Supabase / " +
        "Railway / Vercel Postgres) for a persistent deployment.",
    );
  }
  const client = new PGlite(dir);
  await client.waitReady;
  return drizzle(client, { schema }) as unknown as Db;
}

/**
 * The single Drizzle handle used by the whole application. Initialised at module load so that
 * importing this module never throws – `next build` works with or without a reachable database.
 */
export const db: Db = (g.__aethrynDb ??= DRIVER === "postgres" ? await createPostgres() : await createPglite());

/* ------------------------------------------------------------------ */
/*  Migrations                                                          */
/* ------------------------------------------------------------------ */

/**
 * Applies the SQL migrations in `drizzle/` exactly once, tracked by the migration table that
 * Drizzle maintains itself. Identical behaviour on node-postgres and PGlite, so the schema can
 * never drift between the two drivers.
 */
export async function migrate(): Promise<void> {
  if (!g.__aethrynMigrated) {
    g.__aethrynMigrated = (async () => {
      const path = await import("node:path");
      const fs = await import("node:fs");
      const migrationsFolder = path.resolve(process.cwd(), "drizzle");
      if (!fs.existsSync(migrationsFolder)) {
        console.warn("[db] drizzle/ migrations folder not found – skipping migrations.");
        return;
      }
      if (DRIVER === "postgres") {
        const { migrate } = await import("drizzle-orm/node-postgres/migrator");
        await migrate(db as never, { migrationsFolder });
      } else {
        const { migrate } = await import("drizzle-orm/pglite/migrator");
        await migrate(db as never, { migrationsFolder });
      }
    })().catch((e) => {
      g.__aethrynMigrated = undefined;
      throw e;
    });
  }
  return g.__aethrynMigrated;
}

/** True when the schema actually contains the tables Aethryn needs. */
export async function schemaReady(): Promise<boolean> {
  try {
    const r = await db.execute(sql`select to_regclass('public.providers') as t`);
    const t = (r.rows?.[0] as { t: string | null } | undefined)?.t;
    return !!t;
  } catch {
    return false;
  }
}

export { schema };
export * as tables from "./schema";
