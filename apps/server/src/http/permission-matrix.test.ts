/**
 * P1-05 / S6 / S7: generated tests. Every route that declares `config.permission` is called by
 * every role; the expected outcome comes from the shared PERMISSION_MATRIX (doc/02 §3), so adding
 * a route or changing the matrix updates the test automatically.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import { ROLES, roleHasPermission, type Permission, type Role } from '@lkc/shared';
import { buildApp } from './app.js';
import { RoomService } from '../services/rooms.js';
import { AuditLogService } from '../services/auditLog.js';
import { PlatformService } from '../services/platform.js';
import { OverviewService } from '../services/overview.js';
import { WhereIsService } from '../services/whereIs.js';
import { SessionService } from '../services/sessions.js';
import {
  FakeLiveKit,
  FakeRegistry,
  MemoryAudit,
  bearer,
  fakeOidc,
  noSessions,
  silentLog,
  FAKE_SESSION_ID,
  fakeSessionDb,
} from '../test/fakes.js';

type RouteInfo = {
  method: HTTPMethods;
  url: string;
  permission: Permission | 'authenticated' | 'platform-admin';
};

const PARAMS: Record<string, string> = {
  project: 'support',
  room: 'r1',
  identity: 'u1',
  trackSid: 'TR_abc',
  id: FAKE_SESSION_ID,
};

/** A valid body per route, so that an allowed role passes validation. */
function bodyFor(method: string, url: string): unknown {
  if (method === 'POST' && url.endsWith('/rooms')) return { name: 'new-room' };
  if (method === 'PATCH' && url.endsWith('/metadata')) return { metadata: '{}' };
  if (method === 'PATCH' && url.endsWith('/:identity')) return { name: 'x' };
  if (url.endsWith('/mute')) return { muted: true };
  return undefined;
}

const fill = (url: string, params = PARAMS) =>
  url
    .replace(':id/test', '00000000-0000-7000-8000-0000000000c1/test')
    .replace(/:(\w+)/g, (_, k: string) => params[k] ?? k) +
  (url.endsWith('/whereis') ? '?q=sa' : '');

let app: FastifyInstance;
let audit: MemoryAudit;
const routes: RouteInfo[] = [];

beforeAll(async () => {
  audit = new MemoryAudit();
  const roomSvc = new RoomService({ livekit: new FakeLiveKit(), audit });
  app = await buildApp({
    log: silentLog,
    db: { systemPool: null as never },
    oidc: fakeOidc,
    sessions: noSessions,
    registry: new FakeRegistry(),
    rooms: roomSvc,
    history: new SessionService(fakeSessionDb(), audit),
    auditLog: new AuditLogService(fakeSessionDb(), audit),
    whereIs: new WhereIsService(fakeSessionDb(), roomSvc, audit),
    overview: new OverviewService(fakeSessionDb(), roomSvc, audit),
    platform: new PlatformService(new FakeRegistry(), new FakeLiveKit(), audit, null as never),
    rateLimitPerMinute: 100_000,
  });
  await app.ready();
  for (const r of ROUTE_TABLE) if (app.hasRoute({ method: r.method, url: r.url })) routes.push(r);
});
afterAll(() => app.close());

/** The API surface under test. Kept in step with routes/api.ts by the "all routes covered" test. */
const ROUTE_TABLE: RouteInfo[] = [
  { method: 'GET', url: '/api/v1/me', permission: 'authenticated' },
  { method: 'GET', url: '/api/v1/projects/:project/sessions', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/projects/:project/sessions/:id', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/projects/:project/sessions/:id/export', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/platform/connections', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/platform/projects', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/platform/health', permission: 'platform:admin' },
  { method: 'POST', url: '/api/v1/platform/connections/:id/test', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/projects/:project/overview', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/projects/:project/overview/series', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/projects/:project/whereis', permission: 'rooms:read' },
  { method: 'GET', url: '/api/v1/projects/:project/audit', permission: 'audit:read' },
  { method: 'GET', url: '/api/v1/projects/:project/audit/export', permission: 'audit:read' },
  { method: 'GET', url: '/api/v1/projects/:project/rooms', permission: 'rooms:read' },
  { method: 'POST', url: '/api/v1/projects/:project/rooms', permission: 'rooms:write' },
  { method: 'GET', url: '/api/v1/projects/:project/rooms/:room', permission: 'rooms:read' },
  { method: 'DELETE', url: '/api/v1/projects/:project/rooms/:room', permission: 'rooms:write' },
  {
    method: 'PATCH',
    url: '/api/v1/projects/:project/rooms/:room/metadata',
    permission: 'rooms:write',
  },
  {
    method: 'GET',
    url: '/api/v1/projects/:project/rooms/:room/participants',
    permission: 'rooms:read',
  },
  {
    method: 'GET',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity',
    permission: 'rooms:read',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity',
    permission: 'participants:write',
  },
  {
    method: 'PATCH',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity',
    permission: 'participants:write',
  },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity/tracks/:trackSid/mute',
    permission: 'participants:write',
  },
];

describe('route inventory', () => {
  it('every /api route declares a permission and is in the matrix table', async () => {
    const declared: string[] = [];
    // Re-register to capture route options via onRoute.
    const { default: Fastify } = await import('fastify');
    const f = Fastify();
    f.addHook('onRoute', (opts) => {
      if (!opts.url.startsWith('/api/')) return;
      const methods = Array.isArray(opts.method) ? opts.method : [opts.method];
      for (const m of methods) {
        if (m === 'HEAD') continue;
        expect(opts.config?.permission, `${m} ${opts.url} has no config.permission`).toBeDefined();
        declared.push(`${m} ${opts.url}`);
      }
    });
    const { apiRoutes } = await import('./routes/api.js');
    await apiRoutes(f, {
      registry: new FakeRegistry(),
      rooms: new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
      history: new SessionService(fakeSessionDb(), new MemoryAudit()),
      auditLog: new AuditLogService(fakeSessionDb(), new MemoryAudit()),
      platform: new PlatformService(
        new FakeRegistry(),
        new FakeLiveKit(),
        new MemoryAudit(),
        null as never,
      ),
      overview: new OverviewService(
        fakeSessionDb(),
        new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
        new MemoryAudit(),
      ),
      whereIs: new WhereIsService(
        fakeSessionDb(),
        new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
        new MemoryAudit(),
      ),
    });
    await f.ready();
    expect(declared.sort()).toEqual(ROUTE_TABLE.map((r) => `${r.method} ${r.url}`).sort());
    expect(routes).toHaveLength(ROUTE_TABLE.length);
  });
});

describe.each(ROLES)('role %s', (role: Role) => {
  it.each(ROUTE_TABLE.map((r) => [`${r.method} ${r.url}`, r] as const))('%s', async (_name, r) => {
    const res = await app.inject({
      method: r.method,
      url: fill(r.url),
      headers: bearer(role, role === 'platform-admin' ? '' : 'support'),
      ...(bodyFor(r.method, r.url) !== undefined
        ? { payload: bodyFor(r.method, r.url) as object }
        : {}),
    });
    const allowed =
      r.permission === 'authenticated' || roleHasPermission(role, r.permission as Permission);
    if (allowed) {
      expect(res.statusCode, res.body).toBeLessThan(400);
    } else {
      expect(res.statusCode, res.body).toBe(403);
    }
  });
});

describe('cross-project isolation (S7)', () => {
  const projectRoutes = ROUTE_TABLE.filter((r) => r.url.includes(':project'));

  it.each(projectRoutes.map((r) => [`${r.method} ${r.url}`, r] as const))(
    '%s → 404 for a non-member',
    async (_n, r) => {
      const res = await app.inject({
        method: r.method,
        url: fill(r.url),
        headers: bearer('admin', 'sales'),
        ...(bodyFor(r.method, r.url) !== undefined
          ? { payload: bodyFor(r.method, r.url) as object }
          : {}),
      });
      expect(res.statusCode).toBe(404);
    },
  );

  it('a room of another project is 404 even inside my own project URL', async () => {
    // sales--r1 exists, but a support member asking for "../sales--r1"-like names only reaches support--*
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/support/rooms/sales--r1',
      headers: bearer('admin', 'support'),
    });
    expect(res.statusCode).toBe(404);
  });

  it('room lists only contain the project rooms, without prefix (R6)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/sales/rooms',
      headers: bearer('viewer', 'sales'),
    });
    expect(res.json().items.map((r: { name: string }) => r.name)).toEqual(['r1']);
  });
});

describe('auth', () => {
  it('no credentials → 401 problem+json', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('invalid bearer → 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: 'Bearer nope' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('denials are audited (P7)', async () => {
    const before = audit.entries.length;
    await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/support/rooms/r1',
      headers: bearer('viewer'),
    });
    const e = audit.entries.slice(before).find((x) => x.action === 'room.delete');
    expect(e?.result).toBe('denied');
  });
});
