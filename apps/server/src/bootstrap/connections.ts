import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { projectSlugSchema } from '@lkc/shared';
import type { Db } from '../db/client.js';
import { connections, projects } from '../db/schema.js';
import { roomPrefixFor } from '../services/roomScope.js';

/** CONNECTIONS_BOOTSTRAP file (doc/11 §4.4). Secrets are references only (R5). */
const bootstrapSchema = z.object({
  connections: z
    .array(
      z.object({
        id: z.uuid().optional(), // fixed id, so the LiveKit webhook URL is known in advance (IMP-007)
        name: z.string().min(1),
        url: z.url(),
        apiKey: z.string().min(1),
        apiSecretRef: z.string().regex(/^[A-Za-z0-9_.-]+$/),
        mode: z.enum(['shared', 'dedicated']),
        prometheusUrl: z.url().optional(),
      }),
    )
    .default([]),
  projects: z
    .array(
      z.object({
        slug: projectSlugSchema,
        name: z.string().min(1),
        connection: z.string().min(1),
        /** '' prefix on a shared connection: the single legacy "default" project (doc/03 §8). */
        default: z.boolean().default(false),
        keycloakGroup: z.string().optional(),
      }),
    )
    .default([]),
});
export type Bootstrap = z.infer<typeof bootstrapSchema>;

export async function loadBootstrapFile(file: string): Promise<Bootstrap> {
  return bootstrapSchema.parse(parse(await readFile(file, 'utf8')));
}

/**
 * Upserts connections and projects. Existing rows are updated (except their ids), never deleted:
 * removing a project is an explicit archive action.
 */
export async function applyBootstrap(db: Db, data: Bootstrap, log?: Logger): Promise<void> {
  await db.transaction(async (tx) => {
    // API and jobs (and every replica) start at the same time: serialise the upsert, otherwise the
    // second one fails on the primary key of the fixed connection id.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('console_bootstrap'))`);
    const ids = new Map<string, { id: string; mode: 'shared' | 'dedicated' }>();
    for (const c of data.connections) {
      const values = {
        name: c.name,
        url: c.url,
        apiKey: c.apiKey,
        apiSecretRef: c.apiSecretRef,
        mode: c.mode,
        prometheusUrl: c.prometheusUrl ?? null,
      };
      const [row] = await tx
        .insert(connections)
        .values({
          ...values,
          id: c.id ?? (sql`console_uuidv7()` as unknown as string),
          status: 'unknown',
          createdAt: new Date(),
        })
        .onConflictDoUpdate({ target: connections.name, set: values })
        .returning({ id: connections.id, mode: connections.mode });
      ids.set(c.name, row!);
    }
    for (const p of data.projects) {
      const conn = ids.get(p.connection);
      if (!conn) throw new Error(`project "${p.slug}": unknown connection "${p.connection}"`);
      const values = {
        name: p.name,
        connectionId: conn.id,
        roomPrefix: roomPrefixFor(p.slug, conn.mode, p.default),
        keycloakGroup: p.keycloakGroup ?? `/projects/${p.slug}`,
      };
      await tx
        .insert(projects)
        .values({
          ...values,
          id: sql`console_uuidv7()` as unknown as string,
          slug: p.slug,
          createdAt: new Date(),
        })
        .onConflictDoUpdate({ target: projects.slug, set: values });
    }
  });
  log?.info(
    { connections: data.connections.length, projects: data.projects.length },
    'bootstrap applied',
  );
}
