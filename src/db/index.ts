import { drizzle as drizzleNodePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import * as schema from "./schema";
import { INLINE_MIGRATIONS } from "./migrations.generated";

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

/**
 * Derive an explicit TLS configuration from the connection string.
 *
 * `pg-connection-string` rewrites `sslmode` itself and emits a deprecation warning for the
 * libpq semantics it now defaults to, so we strip the parameter and make the decision here.
 * `require` keeps certificate verification on by default – that is what Neon, Supabase and
 * Railway all use – and only downgrades when the server presents a certificate we cannot verify.
 */
function sslFor(url: string): false | { rejectUnauthorized: boolean } {
  const mode = (/\bsslmode=([^&]+)/i.exec(url)?.[1] ?? "").toLowerCase();
  if (mode === "disable") return false;
  if (mode === "no-verify") return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

/** Remove `sslmode` from the URL so `pg` does not re-interpret it (and does not warn about it). */
function stripSslMode(url: string): string {
  return url.replace(/([?&])sslmode=[^&]*&?/i, (m, p) => (p === "?" ? "?" : "")).replace(/[?&]$/, "");
}

async function createPostgres(): Promise<Db> {
  const { Pool } = await import("pg");
  const url = PG_URL;
  const makePool = (ssl: false | { rejectUnauthorized: boolean }) =>
    new Pool({
      connectionString: stripSslMode(url),
      // Keep the pool small on serverless so we never exhaust the provider's connection limit.
      max: IS_SERVERLESS ? 3 : 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ssl,
    });

  let ssl = sslFor(url);
  let pool = makePool(ssl);
  pool.on("error", (e) => {
    // A dead idle socket must never crash the serverless runtime.
    console.error("[db] idle client error:", (e as Error)?.message);
  });

  // If the host presents a certificate we cannot verify (some self-hosted or private-CA
  // Postgres), retry once without verification instead of failing to boot.
  try {
    const probe = await pool.connect();
    probe.release();
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    if (ssl !== false && /certificate|self.signed|unable to verify|SSL error/i.test(msg)) {
      console.warn(`[db] TLS verification failed (${msg.slice(0, 120)}) – retrying without certificate checks.`);
      await pool.end().catch(() => {});
      ssl = { rejectUnauthorized: false };
      pool = makePool(ssl);
      pool.on("error", (err) => console.error("[db] idle client error:", (err as Error)?.message));
      const probe = await pool.connect();
      probe.release();
    } else {
      await pool.end().catch(() => {});
      throw e;
    }
  }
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
 * Applies the SQL migrations exactly once, tracked by the same `drizzle.__drizzle_migrations`
 * table that `drizzle-kit migrate` writes to. The statements are inlined into the bundle by
 * `scripts/sync-migrations.mjs`, so migrations work identically on a long-running server, on
 * PGlite and inside a serverless function where the filesystem is not guaranteed to be present.
 */
export async function migrate(): Promise<void> {
  if (!g.__aethrynMigrated) {
    g.__aethrynMigrated = (async () => {
      if (!INLINE_MIGRATIONS.length) {
        console.warn("[db] no inline migrations found – run `npm run db:sync`.");
        return;
      }
      // Drizzle's own bookkeeping schema/table, so `drizzle-kit migrate` and this runner
      // never try to apply the same migration twice.
      await db.execute(sql`create schema if not exists drizzle`);
      await db.execute(sql`create table if not exists drizzle.__drizzle_migrations (
        id serial primary key,
        hash text not null,
        created_at bigint
      )`);

      const rows = await db.execute<{ created_at: number | string | null }>(
        sql`select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`,
      );
      const lastApplied = Number(rows.rows?.[0]?.created_at ?? 0);

      for (const m of INLINE_MIGRATIONS) {
        if (m.when <= lastApplied) continue;
        console.log(`[db] applying migration ${m.tag}…`);
        for (const statement of m.statements) {
          await db.execute(sql.raw(statement));
        }
        await db.execute(sql`insert into drizzle.__drizzle_migrations ("hash", "created_at") values(${m.hash}, ${m.when})`);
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

/**
 * Runs a database call again when the connection was dropped.
 *
 * A pooled connection (Neon, Supabase, PgBouncer) can be closed by the pooler at any moment,
 * and a query that is in flight when that happens fails even though the database is perfectly
 * healthy. These calls are retried a few times, with a short pause in between, so a long turn
 * is never lost to a hiccup in the connection.
 */
const TRANSIENT = /terminated unexpectedly|connection reset|ECONNRESET|ETIMEDOUT|EPIPE|timeout exceeded when trying to connect|server closed the connection|terminating connection/i;

export async function withDbRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const message = (e as Error)?.message ?? "";
      const cause = (e as { cause?: { message?: string } })?.cause?.message ?? "";
      if (!TRANSIENT.test(message) && !TRANSIENT.test(cause)) throw e;
      if (attempt === tries - 1) break;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw last;
}
