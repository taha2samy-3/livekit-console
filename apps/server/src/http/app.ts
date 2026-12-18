import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { Logger } from 'pino';
import { randomUUID } from 'node:crypto';
import type { Databases } from '../db/client.js';
import { migrationsUpToDate } from '../db/migrate.js';
import { errorHandler } from './problem.js';
import { authPlugin, type OidcPort } from './auth-plugin.js';
import { apiRoutes } from './routes/api.js';
import { authRoutes, type AuthRouteDeps } from './routes/auth.js';
import { eventRoutes, type EventRouteDeps } from './routes/events.js';
import type { SessionStore } from '../auth/sessions.js';
import type { ProjectRegistry } from '../services/projects.js';
import type { RoomService } from '../services/rooms.js';
import type { AuditLogService } from '../services/auditLog.js';
import type { WhereIsService } from '../services/whereIs.js';
import type { OverviewService } from '../services/overview.js';
import type { SessionService } from '../services/sessions.js';

export type AppDeps = {
  log: Logger;
  db: Pick<Databases, 'systemPool'>;
  oidc: OidcPort;
  sessions: SessionStore;
  registry: ProjectRegistry;
  rooms: RoomService;
  history: SessionService;
  auditLog: AuditLogService;
  whereIs: WhereIsService;
  overview: OverviewService;
  /** Browser login routes; omitted in tests that use Bearer tokens only. */
  auth?: AuthRouteDeps;
  events?: Omit<EventRouteDeps, 'registry'>;
  rateLimitPerMinute?: number;
};

/** Security headers for API responses (doc/13 §2). The SPA's CSP is set by the static server. */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export async function buildApp(d: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: d.log as unknown as FastifyBaseLogger,
    trustProxy: true,
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && /^[\w-]{8,64}$/.test(h) ? h : `req_${randomUUID()}`;
    },
    requestIdHeader: false,
    bodyLimit: 1024 * 1024,
  }) as unknown as FastifyInstance;

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((req, reply) =>
    reply.status(404).type('application/problem+json').send({
      type: 'https://livekit-console/errors/not-found',
      title: 'Not found',
      status: 404,
      requestId: req.id,
    }),
  );
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Request-Id', req.id);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    if (req.url.startsWith('/api/') || req.url.startsWith('/auth/'))
      reply.header('Cache-Control', 'no-store');
  });

  // Keycloak back-channel logout posts application/x-www-form-urlencoded.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    },
  );

  await app.register(cookie);
  // doc/09 §1: 300/min per actor. Keyed by session cookie / bearer, falling back to IP.
  await app.register(rateLimit, {
    max: d.rateLimitPerMinute ?? 300,
    timeWindow: '1 minute',
    keyGenerator: (req) =>
      req.cookies?.lkc_session ?? req.headers.authorization?.slice(-32) ?? req.ip,
    allowList: (req) =>
      req.url === '/healthz' || req.url === '/readyz' || req.url.startsWith('/webhooks/'),
  });
  await app.register(authPlugin, { oidc: d.oidc, sessions: d.sessions });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      const ok = await migrationsUpToDate(d.db.systemPool);
      return reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'migrations-pending' });
    } catch {
      return reply.status(503).send({ status: 'db-unavailable' });
    }
  });

  if (d.auth) await authRoutes(app, d.auth);
  await apiRoutes(app, {
    registry: d.registry,
    rooms: d.rooms,
    history: d.history,
    auditLog: d.auditLog,
    whereIs: d.whereIs,
    overview: d.overview,
  });
  if (d.events) await eventRoutes(app, { ...d.events, registry: d.registry });
  return app;
}
