/**
 * Phase 2 M3–M6 against a real Postgres: SIP isolation and call history, wide events builder and
 * Explorer, saved views, project settings and auto-record, Idempotency-Key, recordings retention
 * with legal hold, token TTL from settings, and the OTel export job.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ParticipantInfo, ParticipantInfo_Kind, Room, WebhookEvent } from '@livekit/protocol';
import type { WebhookEvent as SdkWebhookEvent } from 'livekit-server-sdk';
import type { Role } from '@lkc/shared';
import { applyBootstrap } from '../bootstrap/connections.js';
import { ProjectRegistry, type ProjectContext } from '../services/projects.js';
import { WebhookPipeline } from '../events/webhooks.js';
import { AuditWriter } from '../services/audit.js';
import { actorFromClaims } from '../auth/actor.js';
import { FakeLiveKit, fakeStore, silentLog } from '../test/fakes.js';
import { startTestPg, type TestPg } from '../test/pg.js';
import { SipService } from '../services/sip.js';
import { buildWideEvents, ConsoleEventWriter, WideEventService } from '../services/wideEvents.js';
import { autoRecordHook, SettingsService } from '../services/settings.js';
import { FlowService } from '../services/flows.js';
import { AutomationService } from '../services/automations.js';
import { AlertService } from '../services/alerts.js';
import { ChannelService, Notifier } from '../services/notify.js';
import { ListViewService } from '../services/listViews.js';
import { StorageService } from '../services/storage.js';
import { EgressService } from '../services/egress.js';
import { TokenService } from '../services/tokens.js';
import { runRecordingRetention } from '../services/recordings.js';
import { withIdempotency } from '../services/idempotency.js';
import { runOtelExport, traceIdFor } from '../otel/export.js';

const sdk = (e: WebhookEvent) => e as unknown as SdkWebhookEvent;
const NOW_S = BigInt(Math.floor(Date.now() / 1000));
const CONN_ID = '00000000-0000-7000-8000-0000000000c1';

let pg: TestPg;
let registry: ProjectRegistry;
let audit: AuditWriter;
let support: ProjectContext;
let sales: ProjectContext;
const livekit = new FakeLiveKit();

const actor = (role: Role, project = 'support') =>
  actorFromClaims(
    {
      sub: `u-${role}-${project}`,
      name: role,
      groups: [`/projects/${project}`],
      resource_access: { 'livekit-console': { roles: [role] } },
    },
    { via: 'web', roleClientId: 'livekit-console' },
  );
const admin = actor('admin');
const salesAdmin = actor('admin', 'sales');

beforeAll(async () => {
  pg = await startTestPg();
  await applyBootstrap(pg.dbs.system, {
    connections: [
      {
        id: CONN_ID,
        name: 'test',
        url: 'http://lk.invalid',
        apiKey: 'k',
        apiSecretRef: 'X',
        mode: 'shared',
      },
    ],
    projects: [
      { slug: 'support', name: 'Support', connection: 'test', default: false },
      { slug: 'sales', name: 'Sales', connection: 'test', default: false },
    ],
  });
  registry = new ProjectRegistry(pg.dbs.system, 0);
  audit = new AuditWriter(pg.dbs.system, silentLog);
  support = await registry.resolveForActor(admin, 'support');
  sales = await registry.resolveForActor(salesAdmin, 'sales');
});
afterAll(() => pg?.stop());

describe('SIP (P2-06, P2-07)', () => {
  let sip: SipService;
  beforeAll(() => {
    sip = new SipService(pg.dbs.app, livekit, audit);
  });

  it('a trunk belongs to the project that created it; another project cannot see or use it', async () => {
    const t = await sip.createInbound(admin, support, {
      name: 'in',
      numbers: ['+201000000001'],
      authPassword: 'pw',
    });
    expect(t).toMatchObject({ id: 'ST_1' });
    expect(JSON.stringify(t)).not.toContain('pw');
    expect((await sip.listTrunks(admin, support)).map((x) => x.id)).toContain('ST_1');
    expect(await sip.listTrunks(salesAdmin, sales)).toEqual([]);
    await expect(sip.deleteTrunk(salesAdmin, sales, 'ST_1')).rejects.toMatchObject({
      kind: 'not-found',
    });
    await expect(
      sip.createRule(salesAdmin, sales, {
        name: 'r',
        type: 'individual',
        trunkIds: ['ST_1'],
        roomSuffix: 'c-',
      }),
    ).rejects.toMatchObject({ kind: 'not-found' });
    // RLS as well: the sales role sees no ownership rows of support.
    expect(await sip.owned(salesAdmin, sales, 'inbound_trunk')).toEqual([]);
  });

  it('records SIP calls from webhooks; full numbers only for sip:write', async () => {
    const pipeline = new WebhookPipeline(pg.dbs.systemPool, registry, livekit, silentLog);
    const room = new Room({ sid: 'RM_sip', name: 'support--call-1' });
    await pipeline.ingest(
      CONN_ID,
      sdk(new WebhookEvent({ id: 'EV_S0', event: 'room_started', createdAt: NOW_S, room })),
      {},
    );
    const p = new ParticipantInfo({
      sid: 'PA_sip',
      identity: 'sip_+201001234567',
      kind: ParticipantInfo_Kind.SIP,
      joinedAt: NOW_S,
      attributes: {
        'sip.callID': 'SCL_test',
        'sip.trunkID': 'ST_1',
        'sip.phoneNumber': '+201001234567',
        'sip.trunkPhoneNumber': '+201000000001',
      },
    });
    await pipeline.ingest(
      CONN_ID,
      sdk(
        new WebhookEvent({
          id: 'EV_S1',
          event: 'participant_joined',
          createdAt: NOW_S + 1n,
          room,
          participant: p,
        }),
      ),
      {},
    );
    await pipeline.ingest(
      CONN_ID,
      sdk(
        new WebhookEvent({
          id: 'EV_S2',
          event: 'participant_left',
          createdAt: NOW_S + 30n,
          room,
          participant: p,
        }),
      ),
      {},
    );

    const [full] = await sip.listCalls(admin, support, { state: 'all', limit: 10 });
    expect(full).toMatchObject({
      sipCallId: 'SCL_test',
      direction: 'inbound',
      from: '+201001234567',
      to: '+201000000001',
      room: 'call-1',
      status: 'ended',
    });
    const [masked] = await sip.listCalls(actor('viewer'), support, { state: 'all', limit: 10 });
    expect(masked!.from).toBe('+20…4567');
    expect(await sip.listCalls(salesAdmin, sales, { state: 'all', limit: 10 })).toEqual([]);
  });

  it('the test-call wizard explains a wrong number at the first step', async () => {
    const steps: Array<{ step: string; status: string }> = [];
    await sip.testCall(
      admin,
      support,
      { number: '+209999999999', waitSeconds: 5 },
      (s) => steps.push(s),
      new AbortController().signal,
      10,
    );
    expect(steps[0]).toMatchObject({ step: 'trunk', status: 'fail' });
    expect(steps.slice(1).every((s) => s.status === 'skip')).toBe(true);
  });
});

describe('wide events (P2-11, P2-12)', () => {
  let events: WideEventService;
  const from = new Date(Date.now() - 3600_000).toISOString();
  const to = new Date(Date.now() + 3600_000).toISOString();

  beforeAll(async () => {
    events = new WideEventService(pg.dbs.app, audit);
    const q = (s: string, v: unknown[]) => pg.dbs.systemPool.query(s, v);
    const { rows } = await q(
      `INSERT INTO room_sessions (project_id, connection_id, room_sid, room_name, started_at, ended_at, ended_reason, peak_participants)
       VALUES ($1, $2, 'RM_we', 'support--we', now() - interval '20 minutes', now() - interval '1 minute', 'finished', 2) RETURNING id`,
      [support.id, CONN_ID],
    );
    const rs = rows[0].id;
    // Sara joins, drops (aborted), rejoins; a bot joins.
    await q(
      `INSERT INTO participant_sessions (project_id, room_session_id, participant_sid, identity, name, kind, joined_at, left_at, left_reason)
       VALUES ($1, $2, 'PA_w1', 'sara', 'Sara', 'standard', now() - interval '19 minutes', now() - interval '15 minutes', 'aborted'),
              ($1, $2, 'PA_w2', 'sara', 'Sara', 'standard', now() - interval '14 minutes', now() - interval '2 minutes', 'left'),
              ($1, $2, 'PA_w3', 'bot', 'Bot', 'agent', now() - interval '19 minutes', now() - interval '2 minutes', 'left')`,
      [support.id, rs],
    );
  });

  it('builds sessions with rejoin index and trace id, idempotently', async () => {
    await buildWideEvents(pg.dbs.systemPool, silentLog);
    await pg.dbs.systemPool.query(`DELETE FROM job_cursors WHERE name = 'wide-events'`);
    await buildWideEvents(pg.dbs.systemPool, silentLog); // re-scan: no duplicates
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT type, identity, attrs, trace_id FROM wide_events WHERE project_id = $1 AND room_name = 'we' ORDER BY ts_start, identity`,
      [support.id],
    );
    expect(rows.filter((r) => r.type === 'room.session')).toHaveLength(1);
    expect(rows.filter((r) => r.type === 'agent.session')).toHaveLength(1);
    const sara = rows.filter((r) => r.identity === 'sara');
    expect(sara.map((r) => r.attrs.rejoin_index)).toEqual([0, 1]);
    expect(sara[1].attrs.is_rejoin).toBe(true);
    expect(rows.every((r) => r.trace_id === traceIdFor('RM_we'))).toBe(true);
    const room = rows.find((r) => r.type === 'room.session')!;
    expect(room.attrs).toMatchObject({
      connections_total: 3,
      participants_unique: 2,
      connections_aborted: 1,
    });
  });

  it('Explorer groups and aggregates, scoped to the project', async () => {
    const r = await events.query(admin, support, {
      type: 'participant.session',
      from,
      to,
      filters: [{ field: 'room', op: 'eq', value: 'we' }],
      groupBy: ['status'],
    });
    expect(Object.fromEntries(r.groups.map((g) => [g.keys['status'], g.value]))).toEqual({
      aborted: 1,
      left: 1,
    });
    const other = await events.query(salesAdmin, sales, { type: 'participant.session', from, to });
    expect(other.events.map((e) => e.room)).not.toContain('we');
    const p95 = await events.query(admin, support, {
      type: 'participant.session',
      from,
      to,
      agg: 'p95',
      aggField: 'duration_ms',
    });
    expect(p95.groups[0]!.value).toBeGreaterThan(0);
  });

  it('console.* events need audit:read', async () => {
    const w = new ConsoleEventWriter(pg.dbs.systemPool, silentLog);
    w.push({
      type: 'console.request',
      projectId: support.id,
      start: new Date(),
      end: new Date(),
      status: '200',
      attrs: { route: '/x', method: 'GET' },
    });
    await w.flush();
    await expect(
      events.query(actor('developer'), support, { type: 'console.request', from, to }),
    ).rejects.toMatchObject({ kind: 'permission-denied' });
    const r = await events.query(admin, support, { type: 'console.request', from, to });
    expect(r.events.length).toBeGreaterThan(0);
  });

  it('follow returns recent events of one room', async () => {
    const items = await events.tail(admin, support, { room: 'we' });
    expect(items.length).toBeGreaterThanOrEqual(4);
  });

  it('saved views: create, duplicate name conflicts, delete', async () => {
    const v = await events.saveView(admin, support, {
      name: 'drops',
      query: { type: 'participant.session', filters: [], groupBy: ['status'], range: '24h' },
    });
    await expect(
      events.saveView(admin, support, {
        name: 'drops',
        query: { type: 'participant.session', range: '24h' },
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    expect((await events.views(salesAdmin, sales)).map((x) => x.id)).not.toContain(v.id);
    await events.deleteView(admin, support, v.id);
    expect(await events.views(admin, support)).toEqual([]);
  });
});

describe('settings, auto-record, idempotency, retention, tokens (P2-16, PR A gaps)', () => {
  let settings: SettingsService;
  let storage: StorageService;
  let egress: EgressService;
  let targetId: string;

  beforeAll(async () => {
    settings = new SettingsService(pg.dbs.app, pg.dbs.systemPool, audit);
    storage = new StorageService(pg.dbs.app, fakeStore, audit);
    egress = new EgressService({ db: pg.dbs.app, livekit, storage, store: fakeStore, audit });
    targetId = (
      await storage.create(admin, support, {
        name: 'rec',
        bucket: 'recordings',
        credentialsRef: 'DEV_S3',
      })
    ).id;
  });

  it('settings: defaults, update with an audited diff, telemetry needs its own permission', async () => {
    expect((await settings.get(admin, support)).recording.autoRecord).toBe(false);
    const s = await settings.get(admin, support);
    await settings.put(admin, support, { ...s, tokens: { maxTtlSeconds: 600 } });
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT details FROM audit_log WHERE action = 'settings.update' AND project_id = $1 ORDER BY at DESC LIMIT 1`,
      [support.id],
    );
    expect(rows[0].details.changed).toEqual(['tokens.maxTtlSeconds']);
    await expect(
      settings.put(admin, support, {
        ...s,
        recording: { autoRecord: true, storageTargetId: '00000000-0000-7000-8000-000000000999' },
      }),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(settings.get(actor('developer'), support)).rejects.toMatchObject({
      kind: 'permission-denied',
    });
  });

  it('tokens: the TTL is capped by the project setting', async () => {
    const tokens = new TokenService(pg.dbs.app, livekit, audit);
    await expect(
      tokens.create(admin, support, { room: 'r1', identity: admin.sub, ttlSeconds: 3600 }),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(
      tokens.create(admin, support, { room: 'r1', identity: admin.sub, ttlSeconds: 300 }),
    ).resolves.toBeDefined();
  });

  it('auto-record starts a room composite only when turned on', async () => {
    const hook = autoRecordHook(pg.dbs.systemPool, egress, silentLog);
    const before = livekit.calls.filter((c) => c === 'startEgress').length;
    await hook(support, 'support--auto');
    expect(livekit.calls.filter((c) => c === 'startEgress').length).toBe(before);
    const s = await settings.get(admin, support);
    await settings.put(admin, support, {
      ...s,
      recording: { autoRecord: true, storageTargetId: targetId },
    });
    await hook(support, 'support--auto');
    expect(livekit.calls.filter((c) => c === 'startEgress').length).toBe(before + 1);
    await settings.put(admin, support, { ...s, recording: { autoRecord: false } });
  });

  it('Idempotency-Key: the second request returns the stored response', async () => {
    const fn = vi.fn(async () => ({ egressId: 'EG_idem' }));
    const a = await withIdempotency(pg.dbs.app, admin, support, 'key-12345678', 'egress.start', fn);
    const b = await withIdempotency(pg.dbs.app, admin, support, 'key-12345678', 'egress.start', fn);
    expect(b).toEqual(a);
    expect(fn).toHaveBeenCalledTimes(1);
    await expect(
      withIdempotency(pg.dbs.app, admin, support, 'key-12345678', 'other', fn),
    ).rejects.toMatchObject({ kind: 'conflict' });
    // Per actor: someone else's identical key runs.
    await withIdempotency(
      pg.dbs.app,
      actor('operator'),
      support,
      'key-12345678',
      'egress.start',
      fn,
    );
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retention deletes expired recordings but never one on legal hold', async () => {
    await pg.dbs.systemPool.query(
      `INSERT INTO recordings (project_id, storage_target_id, object_key, expires_at, legal_hold)
       VALUES ($1, $2, 'old/free.mp4', now() - interval '1 day', false),
              ($1, $2, 'old/held.mp4', now() - interval '1 day', true)`,
      [support.id, targetId],
    );
    const del = vi.spyOn(fakeStore, 'delete');
    await runRecordingRetention(pg.dbs.systemPool, fakeStore, silentLog);
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT object_key, deleted_at FROM recordings WHERE object_key LIKE 'old/%' ORDER BY object_key`,
    );
    expect(rows.find((r) => r.object_key === 'old/free.mp4')!.deleted_at).not.toBeNull();
    expect(rows.find((r) => r.object_key === 'old/held.mp4')!.deleted_at).toBeNull();
    expect(del.mock.calls.map((c) => c[1])).not.toContain('old/held.mp4');
  });
});

describe('OTel export job (P2-13)', () => {
  it('sends finished rooms as traces with hashed identities, and advances the cursor', async () => {
    await pg.dbs.systemPool.query(
      `INSERT INTO telemetry_settings (scope, settings) VALUES ('platform', $1)
       ON CONFLICT (scope) DO UPDATE SET settings = EXCLUDED.settings`,
      [
        JSON.stringify({
          enabled: true,
          endpoint: 'http://collector.invalid:4318',
          signals: { traces: true, logs: true, metrics: true, audit: false },
        }),
      ],
    );
    const settings = new SettingsService(pg.dbs.app, pg.dbs.systemPool, audit);
    await settings.setProjectTelemetry(admin, support, { enabled: true, pii: 'hashed' });
    const bodies: Record<string, unknown[]> = {};
    const fetchFn = vi.fn(async (url: string, init: { body: string }) => {
      const sig = url.split('/v1/')[1]!;
      (bodies[sig] ??= []).push(JSON.parse(init.body));
      return new Response('', { status: 200 });
    });
    await runOtelExport({
      pool: pg.dbs.systemPool,
      log: silentLog,
      piiSecret: 'x'.repeat(32),
      environment: 'test',
      fetchFn: fetchFn as never,
    });
    const traces = JSON.stringify(bodies['traces'] ?? []);
    expect(traces).toContain(traceIdFor('RM_we'));
    expect(traces).not.toContain('"sara"');
    expect(traces).not.toContain('+201001234567');
    expect(bodies['metrics']).toBeDefined();
    // Sales did not opt in.
    expect(traces).not.toContain('"sales"');
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT stream, failures, last_success_at FROM otel_export_cursors WHERE project_id = $1`,
      [support.id],
    );
    expect(rows.find((r) => r.stream === 'room_spans')).toMatchObject({ failures: 0 });

    // A collector failure is recorded, not thrown.
    await pg.dbs.systemPool.query(
      `UPDATE otel_export_cursors SET cursor_ts = now() - interval '1 hour', cursor_id = '' WHERE project_id = $1`,
      [support.id],
    );
    const down = vi.fn(async () => new Response('', { status: 503 }));
    await runOtelExport({
      pool: pg.dbs.systemPool,
      log: silentLog,
      piiSecret: 'x'.repeat(32),
      environment: 'test',
      fetchFn: down as never,
    });
    const after = await pg.dbs.systemPool.query(
      `SELECT max(failures) AS f, max(last_error) AS e FROM otel_export_cursors WHERE project_id = $1`,
      [support.id],
    );
    expect(Number(after.rows[0].f)).toBeGreaterThan(0);
    expect(after.rows[0].e).toMatch(/503/);
  });
});

describe('flows & crash-recovery checkpointing (P3-11, ADR-009, ADR-018)', () => {
  it('isolates projects with RLS, gates publish on validation, and resumes crashed runs safely', async () => {
    const flows = new FlowService(pg.dbs.app, audit);
    const created = await flows.create(admin, support, {
      slug: 'support-intake',
      name: 'Support Intake',
    });
    expect(created.latestVersion).toBe(1);
    expect(await flows.list(salesAdmin, sales)).toEqual([]);

    const pub = await flows.publish(admin, support, 'support-intake', {
      version: 1,
      environment: 'production',
    });
    expect(pub).toEqual({ version: 1, environment: 'production' });

    const started = await flows.startRun(admin, support, 'support-intake', {
      roomName: 'ticket-42',
      workerId: 'pod-1',
      initialState: { ticket_id: 'TK-42' },
    });
    const cp1 = await flows.recordCheckpoint(admin, support, 'support-intake', started.run.id, {
      expectedSeq: started.run.seq,
      workerId: 'pod-1',
      event: 'node_completed',
      nodeId: 'collect_issue',
      nextNodeId: 'create_ticket',
      statePatch: { issue: 'Audio echo' },
    });
    const cp2 = await flows.recordCheckpoint(admin, support, 'support-intake', started.run.id, {
      expectedSeq: cp1.run.seq,
      workerId: 'pod-1',
      event: 'tool_completed',
      nodeId: 'create_ticket',
      nextNodeId: 'end',
      toolResult: { idempotencyKey: 'ticket-TK-42-update', resultSummary: { ok: true } },
    });
    await expect(
      flows.recordCheckpoint(admin, support, 'support-intake', started.run.id, {
        expectedSeq: cp1.run.seq,
        workerId: 'pod-stale',
        event: 'node_failed',
        nodeId: 'end',
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });

    const crashed = await flows.recordCheckpoint(admin, support, 'support-intake', started.run.id, {
      expectedSeq: cp2.run.seq,
      workerId: 'pod-1',
      event: 'node_failed',
      nodeId: 'end',
      error: 'OOMKill',
    });
    expect(crashed.run.status).toBe('failed');

    const resumed = await flows.resumeRun(admin, support, 'support-intake', started.run.id, {
      workerId: 'pod-2',
    });
    expect(resumed.resume.pinnedVersion).toBe(1);
    expect(resumed.resume.attempt).toBe(2);
    expect(resumed.resume.nextNodeId).toBe('end');
    expect(resumed.resume.variables).toEqual({ ticket_id: 'TK-42', issue: 'Audio echo' });
    expect(resumed.resume.skipToolNodeIds).toEqual(['create_ticket']);
  });
});

describe('phase 3 services against real Postgres & RLS (automations, alerts, channels, views)', () => {
  it('enforces CRUD, ISO timestamps, duplicate conflicts, and project isolation', async () => {
    const notifier = new Notifier({ from: 'test@console.invalid' });
    const channels = new ChannelService(pg.dbs.app, audit, notifier);
    const automations = new AutomationService(pg.dbs.app, audit);
    const alerts = new AlertService(pg.dbs.app, audit);
    const views = new ListViewService(pg.dbs.app, audit);

    // 1. Notification channels (webhook, secret ref only) + RLS isolation.
    const ch = await channels.create(admin, support, {
      name: 'ops-webhook',
      type: 'webhook',
      urlRef: 'OPS_WEBHOOK_URL',
    });
    expect(new Date(ch.createdAt).toISOString()).toBeTruthy();
    expect(await channels.list(admin, support)).toHaveLength(1);
    expect(await channels.list(salesAdmin, sales)).toEqual([]);

    // 2. Automations: create, cross-project ref rejection, duplicate name, update, runs, delete.
    const auto = await automations.create(admin, support, {
      name: 'dispatch-on-start',
      enabled: true,
      trigger: { type: 'event', event: 'room_started' },
      conditions: [],
      actions: [
        { type: 'dispatch_agent', agentName: 'support-agent' },
        { type: 'notify', channelId: ch.id, message: 'Room started' },
      ],
    });
    expect(new Date(auto.updatedAt).toISOString()).toBeTruthy();
    expect(await automations.list(salesAdmin, sales)).toEqual([]);
    await expect(
      automations.create(admin, support, {
        name: 'dispatch-on-start',
        enabled: true,
        trigger: { type: 'event', event: 'room_started' },
        conditions: [],
        actions: [{ type: 'end_room' }],
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    await expect(
      automations.create(salesAdmin, sales, {
        name: 'steal-channel',
        enabled: true,
        trigger: { type: 'event', event: 'room_started' },
        conditions: [],
        actions: [{ type: 'notify', channelId: ch.id, message: 'nope' }],
      }),
    ).rejects.toMatchObject({ kind: 'validation' });
    const updatedAuto = await automations.update(admin, support, auto.id, {
      name: 'dispatch-on-start',
      enabled: false,
      trigger: { type: 'event', event: 'room_started' },
      conditions: [],
      actions: [{ type: 'dispatch_agent', agentName: 'support-agent-v2' }],
    });
    expect(updatedAuto.enabled).toBe(false);
    expect(await automations.runs(admin, support, auto.id)).toEqual([]);

    // 3. Alerts: create, RLS isolation, duplicate name, update, events, delete.
    const rule = await alerts.create(admin, support, {
      name: 'stalled-webhooks',
      kind: 'webhooks_stalled',
      enabled: true,
      threshold: 10,
      windowMinutes: 10,
      channelIds: [ch.id],
    });
    expect(await alerts.list(admin, support)).toHaveLength(1);
    expect(await alerts.list(salesAdmin, sales)).toEqual([]);
    await expect(
      alerts.create(admin, support, {
        name: 'stalled-webhooks',
        kind: 'webhooks_stalled',
        enabled: true,
        threshold: 5,
        windowMinutes: 5,
        channelIds: [],
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    const updatedRule = await alerts.update(admin, support, rule.id, {
      name: 'stalled-webhooks',
      kind: 'webhooks_stalled',
      enabled: false,
      threshold: 15,
      windowMinutes: 10,
      channelIds: [ch.id],
    });
    expect(updatedRule.enabled).toBe(false);
    expect(await alerts.events(admin, support)).toEqual([]);

    // 4. Saved list views: save, RLS isolation, duplicate name, list, remove.
    const view = await views.save(admin, support, 'sessions', {
      name: 'with-sip',
      params: { has: 'sip' },
    });
    expect(new Date(view.createdAt).toISOString()).toBeTruthy();
    expect(await views.list(admin, support, 'sessions')).toHaveLength(1);
    expect(await views.list(salesAdmin, sales, 'sessions')).toEqual([]);
    await expect(
      views.save(admin, support, 'sessions', { name: 'with-sip', params: { has: 'agent' } }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    await views.remove(admin, support, 'sessions', view.id);
    expect(await views.list(admin, support, 'sessions')).toEqual([]);

    // Clean up created rows.
    await alerts.remove(admin, support, rule.id);
    await automations.remove(admin, support, auto.id);
    await channels.remove(admin, support, ch.id);
  });
});
