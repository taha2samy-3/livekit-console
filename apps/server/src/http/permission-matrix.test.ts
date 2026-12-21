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
import { StorageService } from '../services/storage.js';
import { EgressService } from '../services/egress.js';
import { RecordingService } from '../services/recordings.js';
import { IngressService } from '../services/ingress.js';
import { TokenService } from '../services/tokens.js';
import { WebhookViewerService } from '../services/webhookViewer.js';
import type { MediaDeps } from './routes/media.js';
import type { OpsDeps } from './routes/ops.js';
import { SipService } from '../services/sip.js';
import { AgentService } from '../services/agents.js';
import { WideEventService } from '../services/wideEvents.js';
import { SettingsService } from '../services/settings.js';
import type { Phase3Deps } from './routes/phase3.js';
import { AutomationService } from '../services/automations.js';
import { AlertService } from '../services/alerts.js';
import { ChannelService, Notifier } from '../services/notify.js';
import { ListViewService } from '../services/listViews.js';
import { PlatformSettingsService } from '../services/platformSettings.js';
import {
  FakeLiveKit,
  FakeRegistry,
  MemoryAudit,
  bearer,
  fakeOidc,
  noSessions,
  silentLog,
  FAKE_SESSION_ID,
  fakeMediaDb,
  fakeSessionDb,
  fakeStore,
} from '../test/fakes.js';

function mediaDeps(audit: MemoryAudit): MediaDeps {
  const livekit = new FakeLiveKit();
  const db = fakeMediaDb();
  const storage = new StorageService(db, fakeStore, audit);
  return {
    storage,
    egress: new EgressService({ db, livekit, storage, store: fakeStore, audit }),
    recordings: new RecordingService(db, storage, fakeStore, audit),
    ingress: new IngressService(db, livekit, audit),
    tokens: new TokenService(db, livekit, audit),
    webhooks: new WebhookViewerService(
      db,
      { ingest: async () => ({ status: 'stored', eventId: 'x', projectId: null }) },
      audit,
    ),
    db,
  };
}

/** The platform pool, for telemetry settings: no rows. */
const emptyPool = { query: async () => ({ rows: [], rowCount: 0 }) } as never;

function opsDeps(audit: MemoryAudit): OpsDeps {
  const livekit = new FakeLiveKit();
  const db = fakeMediaDb();
  return {
    sip: new SipService(db, livekit, audit),
    agents: new AgentService(db, livekit, audit),
    wideEvents: new WideEventService(db, audit),
    settings: new SettingsService(db, emptyPool, audit),
    traceLink: async () => null,
    testExport: async () => ({ traceId: '0'.repeat(32) }),
  };
}

const ALL_FEATURES = { participantMove: true, participantRpc: true };

function phase3Deps(audit: MemoryAudit): Phase3Deps {
  const db = fakeMediaDb();
  return {
    automations: new AutomationService(db, audit),
    alerts: new AlertService(db, audit),
    channels: new ChannelService(db, audit, new Notifier({ from: 'x@test' })),
    listViews: new ListViewService(db, audit),
    platformSettings: new PlatformSettingsService(
      emptyPool,
      audit,
      { enabled: true, writeEnabled: true },
      'https://console.test',
    ),
    rooms: new RoomService({ livekit: new FakeLiveKit(), audit, features: ALL_FEATURES }),
  };
}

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
  scope: 'sessions',
};

/** A valid body per route, so that an allowed role passes validation. */
function bodyFor(method: string, url: string, role: Role = 'admin'): unknown {
  if (method === 'POST' && url.endsWith('/rooms')) return { name: 'new-room' };
  if (method === 'POST' && url.endsWith('/storage-targets'))
    return { name: 's3', bucket: 'bkt', credentialsRef: 'DEV_S3' };
  if (method === 'POST' && url.endsWith('/egress'))
    return { type: 'room_composite', room: 'r1', output: { storageTargetId: FAKE_SESSION_ID } };
  if (url.endsWith('/egress/:id/layout')) return { layout: 'grid' };
  if (url.endsWith('/egress/:id/stream')) return { add: ['rtmp://x.invalid/live/key'] };
  if (method === 'POST' && url.endsWith('/egress-presets'))
    return { name: 'p', type: 'room_composite' };
  if (url.endsWith('/recordings/:id/url')) return { purpose: 'download' };
  if (method === 'PATCH' && url.endsWith('/recordings/:id')) return { legalHold: true };
  if (method === 'POST' && url.endsWith('/ingress'))
    return { name: 'cam', type: 'rtmp', room: 'r1', participantIdentity: 'cam' };
  // A token for yourself: only project admins may name another identity.
  if (url.endsWith('/tokens')) return { room: 'r1', identity: `sub-${role}` };
  if (url.endsWith('/playground/token')) return { room: 'r1', mode: 'observe' };
  if (method === 'PATCH' && url.endsWith('/metadata')) return { metadata: '{}' };
  if (method === 'PATCH' && url.endsWith('/:identity')) return { name: 'x' };
  if (url.endsWith('/mute')) return { muted: true };
  if (method === 'PUT' && url.endsWith('/storage-targets/:id'))
    return { name: 's3', bucket: 'bkt', credentialsRef: 'DEV_S3' };
  if (method === 'PUT' && url.endsWith('/egress-presets/:id'))
    return { name: 'p', type: 'room_composite' };
  // Phase 2 ops
  if (url.endsWith('/sip/trunks/inbound')) return { name: 'in', numbers: ['+201000000001'] };
  if (url.endsWith('/sip/trunks/outbound'))
    return { name: 'out', address: 'sip.invalid', numbers: ['+201000000001'] };
  if (method === 'POST' && url.endsWith('/sip/rules'))
    return { name: 'r', type: 'individual', trunkIds: ['ST_1'], roomSuffix: 'call-' };
  if (method === 'POST' && url.endsWith('/sip/calls'))
    return { trunkId: 'ST_1', number: '+201000000003', room: 'r1' };
  if (url.endsWith('/sip/transfer'))
    return { room: 'r1', identity: 'sip_1', transferTo: 'tel:+201000000004' };
  // A number no trunk lists: the wizard fails at step 1 instead of waiting for a call.
  if (url.endsWith('/sip/test-call')) return { number: '+201000000009', waitSeconds: 5 };
  if (method === 'POST' && url.endsWith('/agents/dispatches'))
    return { room: 'r1', agentName: 'bot' };
  if (method === 'POST' && url.endsWith('/agents/definitions')) return { agentName: 'bot' };
  if (url.endsWith('/wide-events/query'))
    return {
      type: 'participant.session',
      from: '2026-01-01T00:00:00Z',
      to: '2026-01-02T00:00:00Z',
      groupBy: ['kind'],
    };
  if (method === 'POST' && url.endsWith('/saved-views'))
    return { name: 'v', query: { type: 'participant.session', range: '24h' } };
  if (method === 'PUT' && url.endsWith('/settings')) return {};
  if (method === 'PUT' && url.endsWith('/telemetry')) return { enabled: false, pii: 'hashed' };
  if (url.endsWith('/telemetry/reexport')) return { from: '2026-01-01T00:00:00Z' };
  // Phase 3
  if (url.endsWith('/automations') || url.endsWith('/automations/:id'))
    return method === 'POST' || method === 'PUT'
      ? {
          name: 'a',
          trigger: { type: 'event', event: 'room_started' },
          actions: [{ type: 'end_room' }],
        }
      : undefined;
  if (method === 'POST' && url.endsWith('/channels'))
    return { type: 'webhook', name: 'c', urlRef: 'ALERTS_URL' };
  if (
    (method === 'POST' && url.endsWith('/alerts')) ||
    (method === 'PUT' && url.endsWith('/alerts/:id'))
  )
    return { name: 'al', kind: 'egress_failures', threshold: 3, windowMinutes: 10 };
  if (method === 'POST' && url.endsWith('/views/:scope'))
    return { name: 'v', params: { room: 'r1' } };
  if (url.endsWith('/move')) return { destinationRoom: 'r2' };
  if (url.endsWith('/rpc')) return { method: 'ping' };
  if (method === 'PUT' && url.endsWith('/platform/mcp'))
    return { enabled: true, writeEnabled: false };
  return undefined;
}

const fill = (url: string, params = PARAMS) =>
  url
    .replace(':id/test', '00000000-0000-7000-8000-0000000000c1/test')
    // SIP ids are LiveKit ids owned by the project (the fake owns ST_1).
    .replace(/\/sip\/(trunks|rules)\/:id$/, '/sip/$1/ST_1')
    .replace(/\/agents\/dispatches\/:id$/, '/agents/dispatches/AD_1?room=r1')
    .replace(/\/wide-events\/tail$/, '/wide-events/tail?room=r1')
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
    media: mediaDeps(audit),
    ops: opsDeps(audit),
    phase3: phase3Deps(audit),
    mcp: {
      services: {
        registry: new FakeRegistry(),
        rooms: roomSvc,
        history: new SessionService(fakeSessionDb(), audit),
        auditLog: new AuditLogService(fakeSessionDb(), audit),
        whereIs: new WhereIsService(fakeSessionDb(), roomSvc, audit),
        overview: new OverviewService(fakeSessionDb(), roomSvc, audit),
        egress: mediaDeps(audit).egress,
        recordings: mediaDeps(audit).recordings,
        ingress: mediaDeps(audit).ingress,
        sip: opsDeps(audit).sip,
        agents: opsDeps(audit).agents,
        wideEvents: opsDeps(audit).wideEvents,
        automations: phase3Deps(audit).automations,
        alerts: phase3Deps(audit).alerts,
      },
      audit,
      limiter: { check: () => undefined } as never,
      version: '0.0.0-test',
      publicUrl: 'http://console.test',
      issuer: 'http://keycloak.test/realms/livekit',
      gate: {
        platform: async () => ({ enabled: true, writeEnabled: true }),
        project: async () => ({ allowed: true, writeAllowed: true }),
      },
    },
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
  // Phase 2 media (routes/media.ts)
  { method: 'GET', url: '/api/v1/projects/:project/storage-targets', permission: 'egress:read' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/storage-targets',
    permission: 'project:settings',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/storage-targets/:id',
    permission: 'project:settings',
  },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/storage-targets/:id/test',
    permission: 'project:settings',
  },
  { method: 'GET', url: '/api/v1/projects/:project/egress', permission: 'egress:read' },
  { method: 'POST', url: '/api/v1/projects/:project/egress', permission: 'egress:write' },
  { method: 'POST', url: '/api/v1/projects/:project/egress/:id/stop', permission: 'egress:write' },
  {
    method: 'PATCH',
    url: '/api/v1/projects/:project/egress/:id/layout',
    permission: 'egress:write',
  },
  {
    method: 'PATCH',
    url: '/api/v1/projects/:project/egress/:id/stream',
    permission: 'egress:write',
  },
  { method: 'GET', url: '/api/v1/projects/:project/egress-presets', permission: 'egress:read' },
  { method: 'POST', url: '/api/v1/projects/:project/egress-presets', permission: 'egress:write' },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/egress-presets/:id',
    permission: 'egress:write',
  },
  { method: 'GET', url: '/api/v1/projects/:project/recordings', permission: 'recordings:read' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/recordings/:id/url',
    permission: 'recordings:read',
  },
  {
    method: 'PATCH',
    url: '/api/v1/projects/:project/recordings/:id',
    permission: 'project:settings',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/recordings/:id',
    permission: 'recordings:delete',
  },
  { method: 'GET', url: '/api/v1/projects/:project/ingress', permission: 'ingress:read' },
  { method: 'POST', url: '/api/v1/projects/:project/ingress', permission: 'ingress:write' },
  { method: 'DELETE', url: '/api/v1/projects/:project/ingress/:id', permission: 'ingress:write' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/ingress/:id/rotate-key',
    permission: 'ingress:write',
  },
  { method: 'POST', url: '/api/v1/projects/:project/tokens', permission: 'tokens:create' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/playground/token',
    permission: 'tokens:create',
  },
  { method: 'GET', url: '/api/v1/projects/:project/webhooks/events', permission: 'webhooks:read' },
  {
    method: 'GET',
    url: '/api/v1/projects/:project/webhooks/events/:id',
    permission: 'webhooks:read',
  },
  { method: 'GET', url: '/api/v1/projects/:project/webhooks/status', permission: 'webhooks:read' },
  { method: 'POST', url: '/api/v1/projects/:project/webhooks/test', permission: 'webhooks:read' },
  // Phase 2 ops (routes/ops.ts) and PUTs added to media
  {
    method: 'PUT',
    url: '/api/v1/projects/:project/storage-targets/:id',
    permission: 'project:settings',
  },
  {
    method: 'PUT',
    url: '/api/v1/projects/:project/egress-presets/:id',
    permission: 'egress:write',
  },
  { method: 'GET', url: '/api/v1/projects/:project/sip/trunks', permission: 'sip:read' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/trunks/inbound', permission: 'sip:write' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/trunks/outbound', permission: 'sip:write' },
  { method: 'DELETE', url: '/api/v1/projects/:project/sip/trunks/:id', permission: 'sip:write' },
  { method: 'GET', url: '/api/v1/projects/:project/sip/rules', permission: 'sip:read' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/rules', permission: 'sip:write' },
  { method: 'DELETE', url: '/api/v1/projects/:project/sip/rules/:id', permission: 'sip:write' },
  { method: 'GET', url: '/api/v1/projects/:project/sip/calls', permission: 'sip:read' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/calls', permission: 'sip:call' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/transfer', permission: 'sip:call' },
  { method: 'POST', url: '/api/v1/projects/:project/sip/test-call', permission: 'sip:call' },
  { method: 'GET', url: '/api/v1/projects/:project/agents/active', permission: 'agents:read' },
  { method: 'GET', url: '/api/v1/projects/:project/agents/dispatches', permission: 'agents:read' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/agents/dispatches',
    permission: 'agents:dispatch',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/agents/dispatches/:id',
    permission: 'agents:dispatch',
  },
  { method: 'GET', url: '/api/v1/projects/:project/agents/definitions', permission: 'agents:read' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/agents/definitions',
    permission: 'project:settings',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/agents/definitions/:id',
    permission: 'project:settings',
  },
  { method: 'POST', url: '/api/v1/projects/:project/wide-events/query', permission: 'events:read' },
  { method: 'GET', url: '/api/v1/projects/:project/wide-events/tail', permission: 'events:read' },
  { method: 'GET', url: '/api/v1/projects/:project/wide-events/:id', permission: 'events:read' },
  { method: 'GET', url: '/api/v1/projects/:project/saved-views', permission: 'events:read' },
  { method: 'POST', url: '/api/v1/projects/:project/saved-views', permission: 'events:read' },
  { method: 'DELETE', url: '/api/v1/projects/:project/saved-views/:id', permission: 'events:read' },
  { method: 'GET', url: '/api/v1/projects/:project/settings', permission: 'project:settings' },
  { method: 'PUT', url: '/api/v1/projects/:project/settings', permission: 'project:settings' },
  { method: 'GET', url: '/api/v1/projects/:project/telemetry', permission: 'telemetry:settings' },
  { method: 'PUT', url: '/api/v1/projects/:project/telemetry', permission: 'telemetry:settings' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/telemetry/reexport',
    permission: 'telemetry:settings',
  },
  { method: 'GET', url: '/api/v1/platform/telemetry', permission: 'platform:admin' },
  { method: 'PUT', url: '/api/v1/platform/telemetry', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/platform/telemetry/status', permission: 'platform:admin' },
  { method: 'POST', url: '/api/v1/platform/telemetry/test', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/telemetry/trace-link', permission: 'authenticated' },
  // Phase 3 (doc/22)
  { method: 'GET', url: '/api/v1/projects/:project/automations', permission: 'automations:read' },
  { method: 'POST', url: '/api/v1/projects/:project/automations', permission: 'automations:write' },
  {
    method: 'PUT',
    url: '/api/v1/projects/:project/automations/:id',
    permission: 'automations:write',
  },
  {
    method: 'DELETE',
    url: '/api/v1/projects/:project/automations/:id',
    permission: 'automations:write',
  },
  {
    method: 'GET',
    url: '/api/v1/projects/:project/automations/:id/runs',
    permission: 'automations:read',
  },
  { method: 'GET', url: '/api/v1/projects/:project/channels', permission: 'alerts:read' },
  { method: 'POST', url: '/api/v1/projects/:project/channels', permission: 'alerts:write' },
  { method: 'DELETE', url: '/api/v1/projects/:project/channels/:id', permission: 'alerts:write' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/channels/:id/test',
    permission: 'alerts:write',
  },
  { method: 'GET', url: '/api/v1/projects/:project/alerts', permission: 'alerts:read' },
  { method: 'POST', url: '/api/v1/projects/:project/alerts', permission: 'alerts:write' },
  { method: 'PUT', url: '/api/v1/projects/:project/alerts/:id', permission: 'alerts:write' },
  { method: 'DELETE', url: '/api/v1/projects/:project/alerts/:id', permission: 'alerts:write' },
  { method: 'GET', url: '/api/v1/projects/:project/alert-events', permission: 'alerts:read' },
  { method: 'GET', url: '/api/v1/projects/:project/views/:scope', permission: 'rooms:read' },
  { method: 'POST', url: '/api/v1/projects/:project/views/:scope', permission: 'rooms:read' },
  { method: 'DELETE', url: '/api/v1/projects/:project/views/:scope/:id', permission: 'rooms:read' },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity/move',
    permission: 'participants:write',
  },
  {
    method: 'POST',
    url: '/api/v1/projects/:project/rooms/:room/participants/:identity/rpc',
    permission: 'participants:write',
  },
  { method: 'GET', url: '/api/v1/features', permission: 'authenticated' },
  { method: 'GET', url: '/api/v1/platform/mcp', permission: 'platform:admin' },
  { method: 'PUT', url: '/api/v1/platform/mcp', permission: 'platform:admin' },
  { method: 'GET', url: '/api/v1/projects/:project/mcp', permission: 'rooms:read' },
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
    const { mediaRoutes } = await import('./routes/media.js');
    await mediaRoutes(f, { ...mediaDeps(new MemoryAudit()), registry: new FakeRegistry() });
    const { opsRoutes } = await import('./routes/ops.js');
    await opsRoutes(f, { ...opsDeps(new MemoryAudit()), registry: new FakeRegistry() });
    const { phase3Routes } = await import('./routes/phase3.js');
    await phase3Routes(f, { ...phase3Deps(new MemoryAudit()), registry: new FakeRegistry() });
    const { mcpRoutes } = await import('./routes/mcp.js');
    await mcpRoutes(f, {
      oidc: fakeOidc,
      publicUrl: 'http://console.test',
      issuer: 'http://keycloak.test/realms/livekit',
      audit: new MemoryAudit(),
      limiter: { check: () => undefined } as never,
      version: '0.0.0-test',
      gate: {
        platform: async () => ({ enabled: true, writeEnabled: true }),
        project: async () => ({ allowed: true, writeAllowed: true }),
      },
      services: {
        registry: new FakeRegistry(),
        rooms: new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
        history: new SessionService(fakeSessionDb(), new MemoryAudit()),
        auditLog: new AuditLogService(fakeSessionDb(), new MemoryAudit()),
        whereIs: new WhereIsService(
          fakeSessionDb(),
          new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
          new MemoryAudit(),
        ),
        overview: new OverviewService(
          fakeSessionDb(),
          new RoomService({ livekit: new FakeLiveKit(), audit: new MemoryAudit() }),
          new MemoryAudit(),
        ),
        egress: mediaDeps(new MemoryAudit()).egress,
        recordings: mediaDeps(new MemoryAudit()).recordings,
        ingress: mediaDeps(new MemoryAudit()).ingress,
        sip: opsDeps(new MemoryAudit()).sip,
        agents: opsDeps(new MemoryAudit()).agents,
        wideEvents: opsDeps(new MemoryAudit()).wideEvents,
        automations: phase3Deps(new MemoryAudit()).automations,
        alerts: phase3Deps(new MemoryAudit()).alerts,
      },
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
      ...(bodyFor(r.method, r.url, role) !== undefined
        ? { payload: bodyFor(r.method, r.url, role) as object }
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
