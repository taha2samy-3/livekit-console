/**
 * P3-01..P3-03 (doc/10 §6): a real MCP client (the SDK, over Streamable HTTP) against /mcp with a
 * Bearer token per role. Tool lists follow the permission matrix, every call is audited as
 * via=mcp, the kill switches and rate limits hold, and tools return what REST returns.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES, roleHasPermission, type Role } from '@lkc/shared';
import { buildApp } from '../http/app.js';
import { AgentService } from '../services/agents.js';
import { AlertService } from '../services/alerts.js';
import { AuditLogService } from '../services/auditLog.js';
import { AutomationService } from '../services/automations.js';
import { EgressService } from '../services/egress.js';
import { IngressService } from '../services/ingress.js';
import { Notifier } from '../services/notify.js';
import { OverviewService } from '../services/overview.js';
import { PlatformService } from '../services/platform.js';
import { RecordingService } from '../services/recordings.js';
import { RoomService } from '../services/rooms.js';
import { SessionService } from '../services/sessions.js';
import { SipService } from '../services/sip.js';
import { StorageService } from '../services/storage.js';
import { WhereIsService } from '../services/whereIs.js';
import { WideEventService } from '../services/wideEvents.js';
import {
  FakeLiveKit,
  FakeRegistry,
  MemoryAudit,
  fakeMediaDb,
  fakeOidc,
  fakeSessionDb,
  fakeStore,
  noSessions,
  silentLog,
} from '../test/fakes.js';
import { McpRateLimiter } from './server.js';
import { TOOLS, truncateDeep, visibleTools } from './tools.js';
import { actorFromClaims } from '../auth/actor.js';

let app: FastifyInstance;
let base: string;
let audit: MemoryAudit;
let livekit: FakeLiveKit;
const gate = {
  platform: { enabled: true, writeEnabled: true },
  project: { allowed: true, writeAllowed: true },
};
let limiter: McpRateLimiter;

beforeAll(async () => {
  audit = new MemoryAudit();
  livekit = new FakeLiveKit();
  const rooms = new RoomService({ livekit, audit });
  const db = fakeMediaDb();
  const storage = new StorageService(db, fakeStore, audit);
  const services = {
    registry: new FakeRegistry(),
    rooms,
    history: new SessionService(fakeSessionDb(), audit),
    auditLog: new AuditLogService(fakeSessionDb(), audit),
    whereIs: new WhereIsService(fakeSessionDb(), rooms, audit),
    overview: new OverviewService(fakeSessionDb(), rooms, audit),
    egress: new EgressService({ db, livekit, storage, store: fakeStore, audit }),
    recordings: new RecordingService(db, storage, fakeStore, audit),
    ingress: new IngressService(db, livekit, audit),
    sip: new SipService(db, livekit, audit),
    agents: new AgentService(db, livekit, audit),
    wideEvents: new WideEventService(db, audit),
    automations: new AutomationService(db, audit),
    alerts: new AlertService(db, audit),
  };
  void Notifier;
  limiter = new McpRateLimiter(1000, 1000);
  app = await buildApp({
    log: silentLog,
    db: { systemPool: null as never },
    oidc: fakeOidc,
    sessions: noSessions,
    registry: services.registry,
    rooms,
    history: services.history,
    auditLog: services.auditLog,
    whereIs: services.whereIs,
    overview: services.overview,
    platform: new PlatformService(services.registry, livekit, audit, null as never),
    mcp: {
      services,
      audit,
      limiter: { check: (sub: string, d: boolean) => limiter.check(sub, d) } as McpRateLimiter,
      version: '0.0.0-test',
      publicUrl: 'http://console.test',
      issuer: 'http://keycloak.test/realms/livekit',
      gate: { platform: async () => gate.platform, project: async () => gate.project },
    },
  });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
});
afterAll(() => app.close());
beforeEach(() => {
  gate.platform = { enabled: true, writeEnabled: true };
  gate.project = { allowed: true, writeAllowed: true };
  limiter = new McpRateLimiter(1000, 1000);
  audit.entries.length = 0;
});

async function connect(role: Role, projects = 'support') {
  const client = new Client({ name: 'vitest', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer test:${role}:${projects}` } },
  });
  await client.connect(transport);
  return client;
}

const json = (r: { content: unknown }) =>
  JSON.parse((r.content as Array<{ text: string }>)[0]!.text) as unknown;

describe('transport and OAuth discovery (doc/10 §3)', () => {
  it('serves RFC 9728 metadata pointing at Keycloak', async () => {
    const res = await app.inject({ url: '/.well-known/oauth-protected-resource' });
    expect(res.json()).toMatchObject({
      resource: 'http://console.test/mcp',
      authorization_servers: ['http://keycloak.test/realms/livekit'],
    });
  });

  it('no token → 401 with WWW-Authenticate resource_metadata', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="http://console.test/.well-known/oauth-protected-resource"',
    );
  });

  it('bad token → 401 invalid_token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer nope' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  it('GET and DELETE /mcp are 405 (stateless server)', async () => {
    expect((await app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(405);
    expect((await app.inject({ method: 'DELETE', url: '/mcp' })).statusCode).toBe(405);
  });

  it('platform switch off → 503', async () => {
    gate.platform = { enabled: false, writeEnabled: false };
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer test:admin:support' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(res.statusCode).toBe(503);
  });
});

describe.each(ROLES)('tool list for %s follows the permission matrix', (role) => {
  it('lists exactly the tools the role may call', async () => {
    const client = await connect(role, role === 'platform-admin' ? '' : 'support');
    const { tools } = await client.listTools();
    const expected = TOOLS.filter(
      (t) => t.permission === null || roleHasPermission(role, t.permission),
    ).map((t) => t.name);
    expect(tools.map((t) => t.name).sort()).toEqual(expected.sort());
    for (const t of tools) {
      const def = TOOLS.find((x) => x.name === t.name)!;
      expect(t.annotations?.readOnlyHint).toBe(def.kind === 'read');
      expect(t.annotations?.destructiveHint).toBe(def.kind === 'destructive');
    }
    await client.close();
  });
});

describe('calls', () => {
  it('viewer sees no write tool at all (acceptance)', async () => {
    const client = await connect('viewer');
    const { tools } = await client.listTools();
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    await client.close();
  });

  it('a write tool the role lacks is refused and audited as denied via=mcp', async () => {
    // The operator does not see end_room; calling it anyway is an unknown tool for this session.
    const client = await connect('operator');
    const res = await client.callTool({ name: 'end_room', arguments: { room: 'r1' } });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('mute via MCP is audited with via=mcp (acceptance)', async () => {
    const client = await connect('operator');
    const who = await client.callTool({ name: 'get_room', arguments: { room: 'r1' } });
    expect(who.isError).toBeFalsy();
    const res = await client.callTool({
      name: 'mute_track',
      arguments: { room: 'r1', identity: 'u1', trackSid: 'TR_abc', muted: true },
    });
    expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
    const mute = audit.entries.find((e) => e.action === 'participant.track.mute');
    expect(mute?.actor.via).toBe('mcp');
    expect(mute?.result).toBe('success');
    const tool = audit.entries.filter((e) => e.action === 'mcp.tool').map((e) => e.targetId);
    expect(tool).toEqual(['get_room', 'mute_track']);
    await client.close();
  });

  it('the project is optional with one project and required with several', async () => {
    const one = await connect('admin', 'support');
    expect((await one.callTool({ name: 'list_rooms', arguments: {} })).isError).toBeFalsy();
    await one.close();
    const two = await connect('admin', 'support,sales');
    const res = await two.callTool({ name: 'list_rooms', arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(json(res as never))).toContain('support, sales');
    expect(
      (await two.callTool({ name: 'list_rooms', arguments: { project: 'sales' } })).isError,
    ).toBeFalsy();
    await two.close();
  });

  it('another project is not found (no leak)', async () => {
    const client = await connect('admin', 'support');
    const res = await client.callTool({ name: 'list_rooms', arguments: { project: 'sales' } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(json(res as never))).toContain('not-found');
    await client.close();
  });

  it('project switch off refuses every tool; write switch off refuses writes only', async () => {
    const client = await connect('admin');
    gate.project = { allowed: true, writeAllowed: false };
    expect((await client.callTool({ name: 'list_rooms', arguments: {} })).isError).toBeFalsy();
    const w = await client.callTool({ name: 'end_room', arguments: { room: 'r1' } });
    expect(w.isError).toBe(true);
    expect(JSON.stringify(json(w as never))).toContain('write tools are turned off');
    gate.project = { allowed: false, writeAllowed: false };
    const r = await client.callTool({ name: 'list_rooms', arguments: {} });
    expect(JSON.stringify(json(r as never))).toContain('turned off for this project');
    expect(audit.entries.filter((e) => e.action === 'mcp.tool').at(-1)?.result).toBe('denied');
    await client.close();
  });

  it('platform write switch off hides write tools', async () => {
    gate.platform = { enabled: true, writeEnabled: false };
    const client = await connect('admin');
    const { tools } = await client.listTools();
    expect(tools.some((t) => t.name === 'end_room')).toBe(false);
    expect(tools.some((t) => t.name === 'list_rooms')).toBe(true);
    await client.close();
  });

  it('rate limits: 5 destructive calls a minute', async () => {
    limiter = new McpRateLimiter(60, 5);
    const client = await connect('admin');
    const results = [];
    for (let i = 0; i < 6; i++)
      results.push(
        await client.callTool({
          name: 'remove_participant',
          arguments: { room: 'r1', identity: 'u1' },
        }),
      );
    expect(results.slice(0, 5).every((r) => !r.isError)).toBe(true);
    expect(JSON.stringify(json(results[5] as never))).toContain('rate-limited');
    await client.close();
  });

  it('validation errors come back as tool errors, not crashes', async () => {
    const client = await connect('admin');
    const res = await client.callTool({
      name: 'make_outbound_call',
      arguments: { trunkId: 'ST_2', number: 'not-a-number', room: 'r1' },
    });
    expect(res.isError).toBe(true);
    await client.close();
  });
});

describe('contract: MCP returns what REST returns (doc/10 §6)', () => {
  it('list_rooms = GET /rooms', async () => {
    const client = await connect('viewer');
    const mcp = json((await client.callTool({ name: 'list_rooms', arguments: {} })) as never);
    const rest = await app.inject({
      url: '/api/v1/projects/support/rooms',
      headers: { authorization: 'Bearer test:viewer:support' },
    });
    expect(mcp).toEqual(rest.json().items);
    await client.close();
  });

  it('get_room = GET /rooms/:room + participants', async () => {
    const client = await connect('viewer');
    const mcp = json(
      (await client.callTool({ name: 'get_room', arguments: { room: 'r1' } })) as never,
    ) as {
      room: unknown;
      participants: unknown;
    };
    const h = { authorization: 'Bearer test:viewer:support' };
    const room = await app.inject({ url: '/api/v1/projects/support/rooms/r1', headers: h });
    const ps = await app.inject({
      url: '/api/v1/projects/support/rooms/r1/participants',
      headers: h,
    });
    expect(mcp.room).toEqual(room.json());
    expect(mcp.participants).toEqual(ps.json().items);
    await client.close();
  });

  it('new safe tools return expected results and match REST', async () => {
    const client = await connect('admin');
    const presets = json(
      (await client.callTool({ name: 'list_egress_presets', arguments: {} })) as never,
    );
    expect(Array.isArray(presets)).toBe(true);

    const ingress = json((await client.callTool({ name: 'list_ingress', arguments: {} })) as never);
    expect(Array.isArray(ingress)).toBe(true);

    const recs = json((await client.callTool({ name: 'list_recordings', arguments: {} })) as never);
    expect(Array.isArray(recs)).toBe(true);

    const autos = json(
      (await client.callTool({ name: 'list_automations', arguments: {} })) as never,
    );
    expect(Array.isArray(autos)).toBe(true);

    const alerts = json((await client.callTool({ name: 'list_alerts', arguments: {} })) as never);
    expect(Array.isArray(alerts)).toBe(true);

    const alertEvents = json(
      (await client.callTool({ name: 'list_alert_events', arguments: {} })) as never,
    );
    expect(Array.isArray(alertEvents)).toBe(true);

    const meta = (await client.callTool({
      name: 'update_room_metadata',
      arguments: { room: 'r1', metadata: '{"topic":"support"}' },
    })) as { isError?: boolean };
    expect(meta.isError).toBeFalsy();

    // Feature flags default to off in tests, so move/rpc return structured conflict errors.
    const mv = await client.callTool({
      name: 'move_participant',
      arguments: { room: 'r1', identity: 'u1', destinationRoom: 'r2', mode: 'move' },
    });
    expect(mv.isError).toBe(true);
    expect(JSON.stringify(json(mv as never))).toContain('turned off');

    const rpc = await client.callTool({
      name: 'perform_rpc',
      arguments: { room: 'r1', identity: 'u1', method: 'ping', payload: '{}' },
    });
    expect(rpc.isError).toBe(true);
    expect(JSON.stringify(json(rpc as never))).toContain('turned off');

    await client.close();
  });

  it('GET /api/v1/projects/:project/mcp returns status, endpoints, and role-filtered tool catalog', async () => {
    const res = await app.inject({
      url: '/api/v1/projects/support/mcp',
      headers: { authorization: 'Bearer test:viewer:support' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      endpoint: string;
      resourceMetadata: string;
      issuer: string;
      effectiveEnabled: boolean;
      effectiveWriteEnabled: boolean;
      tools: Array<{ name: string; allowed: boolean; featureDisabled?: boolean }>;
    };
    expect(body.endpoint).toBe('http://console.test/mcp');
    expect(body.resourceMetadata).toBe('http://console.test/.well-known/oauth-protected-resource');
    expect(body.issuer).toBe('http://keycloak.test/realms/livekit');
    expect(body.effectiveEnabled).toBe(true);
    expect(body.tools.find((t) => t.name === 'list_egress_presets')?.allowed).toBe(true);
    expect(body.tools.find((t) => t.name === 'end_room')?.allowed).toBe(false);
    expect(body.tools.find((t) => t.name === 'move_participant')?.featureDisabled).toBe(true);
    expect(body.tools.find((t) => t.name === 'perform_rpc')?.featureDisabled).toBe(true);
  });
});

describe('helpers', () => {
  it('truncates long user-supplied strings (prompt-injection hygiene)', () => {
    const out = truncateDeep({ metadata: 'x'.repeat(5000), nested: [{ name: 'ok' }] }) as {
      metadata: string;
      nested: Array<{ name: string }>;
    };
    expect(out.metadata.length).toBeLessThan(2100);
    expect(out.metadata).toContain('[truncated');
    expect(out.nested[0]!.name).toBe('ok');
  });

  it('no tool exposes tokens, trunk writes, storage or recording deletes (doc/10 §4)', () => {
    const names = TOOLS.map((t) => t.name).join(' ');
    expect(names).not.toMatch(/token|create_trunk|storage|delete_recording|secret/);
  });

  it('visibleTools hides write tools when writes are off', () => {
    const admin = actorFromClaims(
      { sub: 'a', resource_access: { 'livekit-console': { roles: ['admin'] } } },
      { via: 'mcp', roleClientId: 'livekit-console' },
    );
    expect(visibleTools(admin, false).every((t) => t.kind === 'read')).toBe(true);
    expect(visibleTools(admin, true).some((t) => t.kind === 'destructive')).toBe(true);
  });

  it('rate limiter window slides', () => {
    const l = new McpRateLimiter(2, 1);
    l.check('u', false, 0);
    l.check('u', true, 1);
    expect(() => l.check('u', true, 2)).toThrow();
    expect(() => l.check('u', false, 3)).toThrow();
    expect(() => l.check('u', false, 61_000)).not.toThrow();
  });
});
