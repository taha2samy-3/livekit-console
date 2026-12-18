import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
/** A Drizzle handle bound to one transaction. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type Databases = {
  /** console_app: subject to RLS. Every use must go through `scoped()`. */
  app: Db;
  appPool: pg.Pool;
  /** console_jobs: BYPASSRLS. Webhook pipeline, jobs, auth sessions, bootstrap. */
  system: Db;
  systemPool: pg.Pool;
  close(): Promise<void>;
};

export function createDatabases(appUrl: string, systemUrl: string): Databases {
  const appPool = new pg.Pool({ connectionString: appUrl, max: 10 });
  const systemPool = new pg.Pool({ connectionString: systemUrl, max: 5 });
  return {
    app: drizzle(appPool, { schema }),
    appPool,
    system: drizzle(systemPool, { schema }),
    systemPool,
    async close() {
      await Promise.all([appPool.end(), systemPool.end()]);
    },
  };
}

export type Scope = { projectIds: readonly string[]; isPlatformAdmin: boolean };

/**
 * Runs `fn` in a transaction with the RLS settings applied (doc/08 §4). This is the second layer:
 * services already filter by project, and RLS catches anything that slips through.
 */
export async function scoped<T>(db: Db, scope: Scope, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const ids = `{${scope.projectIds.join(',')}}`;
    await tx.execute(
      sql`SELECT set_config('app.project_ids', ${ids}, true), set_config('app.is_platform_admin', ${String(scope.isPlatformAdmin)}, true)`,
    );
    return fn(tx);
  });
}
