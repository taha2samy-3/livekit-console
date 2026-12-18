import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { safeEqual } from '../../auth/crypto.js';

/**
 * Events the SPI forwards (deploy/keycloak-spi): the same two cases the admin-event poll acts on
 * (user deleted, or updated to enabled=false). Losing a group or role ends the Console session at
 * the next token refresh, as before.
 */
export const KEYCLOAK_EVENT_TYPES = ['USER_DISABLED', 'USER_DELETED'] as const;

const eventSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.enum(KEYCLOAK_EVENT_TYPES),
  userId: z.string().min(1).max(128),
  realm: z.string().max(128).optional(),
  time: z.number().int().optional(),
});

/** Max clock skew between Keycloak and the Console for a signed event. */
export const MAX_SKEW_S = 300;

export function signKeycloakEvent(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export type KeycloakEventDeps = {
  secret: string;
  pool: Pick<pg.Pool, 'query'>;
  deprovision: (sub: string, source: 'event') => Promise<unknown>;
  /** Events from another realm are ignored. */
  realm?: string;
};

/**
 * P3-07 (doc/02 §5.3 method A): the Keycloak Event Listener SPI posts here when a user is disabled
 * or deleted. HMAC-SHA256 over "<timestamp>.<body>" with a shared secret,
 * ±5 min, and the event id is stored so a replay does nothing. The polling (B) and the
 * reconciliation (C) keep running as the safety net.
 */
export async function keycloakEventRoutes(
  app: FastifyInstance,
  d: KeycloakEventDeps,
): Promise<void> {
  await app.register(async (scope) => {
    // HMAC needs the exact bytes: parse JSON ourselves, after the check.
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );

    scope.post('/internal/keycloak-events', async (req, reply) => {
      const body = typeof req.body === 'string' ? req.body : '';
      const ts = req.headers['x-lkc-timestamp'];
      const sig = req.headers['x-lkc-signature'];
      if (typeof ts !== 'string' || typeof sig !== 'string' || !/^\d{9,11}$/.test(ts))
        return reply.status(401).send({ error: 'missing signature' });
      if (Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW_S)
        return reply.status(401).send({ error: 'stale timestamp' });
      if (!safeEqual(sig, signKeycloakEvent(d.secret, ts, body)))
        return reply.status(401).send({ error: 'bad signature' });

      let ev: z.infer<typeof eventSchema>;
      try {
        ev = eventSchema.parse(JSON.parse(body));
      } catch {
        return reply.status(400).send({ error: 'bad event' });
      }
      if (d.realm && ev.realm && ev.realm !== d.realm)
        return reply.status(202).send({ status: 'ignored' });

      const fresh = await d.pool.query(
        `INSERT INTO keycloak_events (id, sub, type) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
        [ev.id, ev.userId, ev.type],
      );
      if (!fresh.rowCount) return reply.status(202).send({ status: 'duplicate' });
      // Answer fast; Keycloak must not wait for LiveKit. Errors are logged, reconcile catches up.
      void d
        .deprovision(ev.userId, 'event')
        .catch((err) =>
          req.log.error({ err, sub: ev.userId }, 'deprovision from Keycloak event failed'),
        );
      return reply.status(202).send({ status: 'accepted' });
    });
  });
}

/** Keep 7 days of event ids (replays older than the skew window are rejected anyway). */
export async function keycloakEventRetention(pool: Pick<pg.Pool, 'query'>): Promise<number> {
  const res = await pool.query(
    `DELETE FROM keycloak_events WHERE received_at < now() - interval '7 days'`,
  );
  return res.rowCount ?? 0;
}
