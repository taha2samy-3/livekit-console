import { sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import { ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

/** RFC-draft Idempotency-Key: printable, short. */
const KEY_RE = /^[\x21-\x7e]{8,128}$/;
/** Stored responses older than this are ignored (and purged by the retention job). */
export const IDEMPOTENCY_TTL_HOURS = 24;

/**
 * IMP-056: the same key from the same actor in the same project returns the stored response
 * instead of running `fn` again. A key reused on another route is a conflict.
 */
export async function withIdempotency<T>(
  db: Db,
  actor: Actor,
  p: ProjectContext,
  key: string | undefined,
  route: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  if (!KEY_RE.test(key))
    throw new ServiceError('validation', 'Invalid request', 'Invalid Idempotency-Key');
  const scope = { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  const prev = await scoped(db, scope, (tx) =>
    tx.execute<{ route: string; response: T }>(sql`
      SELECT route, response FROM idempotency_keys
      WHERE project_id = ${p.id} AND actor_sub = ${actor.sub} AND key = ${key}
        AND created_at > now() - make_interval(hours => ${IDEMPOTENCY_TTL_HOURS})`),
  );
  const hit = prev.rows[0];
  if (hit) {
    if (hit.route !== route)
      throw new ServiceError(
        'conflict',
        'Conflict',
        'Idempotency-Key was used for another request',
      );
    return hit.response;
  }
  const out = await fn();
  await scoped(db, scope, (tx) =>
    tx.execute(sql`
      INSERT INTO idempotency_keys (project_id, actor_sub, key, route, response)
      VALUES (${p.id}, ${actor.sub}, ${key}, ${route}, ${JSON.stringify(out)}::jsonb)
      ON CONFLICT (project_id, actor_sub, key) DO NOTHING`),
  );
  return out;
}
