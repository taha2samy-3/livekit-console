import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import type { Logger } from 'pino';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Plain-SQL migration runner. Drizzle ORM is used for typed queries, but partitions, RLS and grants
 * are written by hand, so migrations are SQL files applied in order. A sha256 is stored per file:
 * editing a migration that already ran fails loudly (R12).
 */
export async function migrate(connectionString: string, log?: Logger, dir = MIGRATIONS_DIR) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    // One migrator at a time (e.g. two Helm hooks racing).
    await client.query('SELECT pg_advisory_lock(727274)');
    const applied = new Map(
      (
        await client.query<{ name: string; sha256: string }>(
          'SELECT name, sha256 FROM schema_migrations',
        )
      ).rows.map((r) => [r.name, r.sha256]),
    );
    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      const sha = createHash('sha256').update(sql).digest('hex');
      const prev = applied.get(file);
      if (prev) {
        if (prev !== sha)
          throw new Error(
            `Migration ${file} changed after it was applied (R12). Add a new migration.`,
          );
        continue;
      }
      log?.info({ migration: file }, 'applying migration');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)', [
          file,
          sha,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
    return files;
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
    await client.end();
  }
}

/** /readyz: every migration file on disk has been applied. */
export async function migrationsUpToDate(pool: pg.Pool, dir = MIGRATIONS_DIR): Promise<boolean> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f));
  const { rows } = await pool.query<{ name: string }>('SELECT name FROM schema_migrations');
  const done = new Set(rows.map((r) => r.name));
  return files.every((f) => done.has(f));
}
