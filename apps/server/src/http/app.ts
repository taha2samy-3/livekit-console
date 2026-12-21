import { SpanStatusCode } from '@opentelemetry/api';
import { instruments, tracer } from '../telemetry/index.js';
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
import { mediaRoutes, type MediaDeps } from './routes/media.js';
import { opsRoutes, type OpsDeps } from './routes/ops.js';
import { phase3Routes, type Phase3Deps } from './routes/phase3.js';
import { flowRoutes, type FlowDeps } from './routes/flows.js';
import { mcpRoutes, type McpRouteDeps } from './routes/mcp.js';
import { keycloakEventRoutes, type KeycloakEventDeps } from './routes/keycloakEvents.js';
import type { ConsoleEventWriter } from '../services/wideEvents.js';
import type { SessionStore } from '../auth/sessions.js';
import type { ProjectRegistry } from '../services/projects.js';
import type { RoomService } from '../services/rooms.js';
import type { AuditLogService } from '../services/auditLog.js';
import type { WhereIsService } from '../services/whereIs.js';
import type { OverviewService } from '../services/overview.js';
import type { PlatformService } from '../services/platform.js';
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
  platform: PlatformService;
  /** Browser login routes; omitted in tests that use Bearer tokens only. */
  auth?: AuthRouteDeps;
  events?: Omit<EventRouteDeps, 'registry'>;
  /** Phase 2 media routes (egress, recordings, ingress, tokens, webhooks viewer). */
  media?: MediaDeps;
  /** Phase 2 operations routes (SIP, agents, Event Log, settings, telemetry). */
  ops?: OpsDeps;
  /** Phase 3: automations, alerts, channels, list views, move/RPC, MCP switches. */
  phase3?: Phase3Deps;
  /** P3-11 AI Flow Builder & crash-recovery checkpointing (ADR-009 / ADR-018). */
  flows?: FlowDeps;
  /** MCP server on /mcp (doc/10); the Bearer check uses `oidc`. */
  mcp?: Omit<McpRouteDeps, 'oidc'>;
  /** Keycloak Event Listener SPI receiver (P3-07); only when KEYCLOAK_EVENTS_SECRET is set. */
  keycloakEvents?: KeycloakEventDeps;
  /** `console.request` wide events (IMP-038); omitted in tests. */
  consoleEvents?: ConsoleEventWriter;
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
  // Server span and duration metric per request. Route templates only: no URLs, no user data.
  app.addHook('onRequest', async (req) => {
    (req as { _t0?: number })._t0 = performance.now();
  });
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unmatched';
    const t0 = (req as { _t0?: number })._t0 ?? performance.now();
    instruments.httpDuration.record((performance.now() - t0) / 1000, {
      'http.request.method': req.method,
      'http.route': route,
      'http.response.status_code': reply.statusCode,
    });
    const span = tracer.startSpan(`${req.method} ${route}`, {
      startTime: Date.now() - (performance.now() - t0),
      attributes: {
        'http.request.method': req.method,
        'http.route': route,
        'http.response.status_code': reply.statusCode,
      },
    });
    if (reply.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
    if (d.consoleEvents && req.url.startsWith('/api/')) {
      const slug = (req.params as { project?: string } | undefined)?.project;
      const projectId = slug
        ? ((await d.registry.all().catch(() => [])).find((p) => p.slug === slug)?.id ?? null)
        : null;
      const actor = req.actor;
      d.consoleEvents.push({
        type: 'console.request',
        projectId,
        start: new Date(Date.now() - (performance.now() - t0)),
        end: new Date(),
        status: String(reply.statusCode),
        traceId: span.spanContext().traceId,
        attrs: {
          method: req.method,
          route,
          status_code: reply.statusCode,
          request_id: req.id,
          ...(actor ? { actor_sub: actor.sub, via: actor.via } : {}),
        },
      });
    }
  });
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
      req.url === '/healthz' ||
      req.url === '/readyz' ||
      req.url.startsWith('/webhooks/') ||
      req.url.startsWith('/internal/'),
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
    platform: d.platform,
  });
  if (d.events) await eventRoutes(app, { ...d.events, registry: d.registry });
  if (d.media) await mediaRoutes(app, { ...d.media, registry: d.registry });
  if (d.ops) await opsRoutes(app, { ...d.ops, registry: d.registry });
  if (d.phase3) await phase3Routes(app, { ...d.phase3, registry: d.registry });
  if (d.flows) await flowRoutes(app, { ...d.flows, registry: d.registry });
  if (d.mcp) await mcpRoutes(app, { ...d.mcp, oidc: d.oidc });
  if (d.keycloakEvents) await keycloakEventRoutes(app, d.keycloakEvents);
  return app;
}
