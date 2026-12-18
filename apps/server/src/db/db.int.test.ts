/**
 * P1-03 / P1-06 / P1-09 / P1-10 against a real Postgres (Testcontainers): migrations, RLS,
 * append-only audit, bootstrap, webhook pipeline and reconcile-rooms.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cp, mkdtemp, appendFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import {
  EgressInfo,
  EgressStatus,
  FileInfo,
  ParticipantInfo,
  ParticipantInfo_Kind,
  Room,
  RoomCompositeEgressRequest,
  WebhookEvent,
} from '@livekit/protocol';
import type { WebhookEvent as SdkWebhookEvent } from 'livekit-server-sdk';

/** The SDK narrows `event` to a union of names; the protocol class uses string. */
const sdk = (e: WebhookEvent) => e as unknown as SdkWebhookEvent;
import { scoped } from './client.js';
import { migrate, MIGRATIONS_DIR } from './migrate.js';
import { applyBootstrap } from '../bootstrap/connections.js';
import { ProjectRegistry } from '../services/projects.js';
import { WebhookPipeline } from '../events/webhooks.js';
import { reconcileEgress, reconcileRooms } from '../jobs/reconcile.js';
import { AuditWriter } from '../services/audit.js';
import { actorFromClaims, systemActor } from '../auth/actor.js';
import { SessionService } from '../services/sessions.js';
import { AuditLogService } from '../services/auditLog.js';
import { RoomService } from '../services/rooms.js';
import { WhereIsService } from '../services/whereIs.js';
import { OverviewService } from '../services/overview.js';
import { Deprovisioner } from '../services/deprovision.js';
import type { ProjectContext } from '../services/projects.js';
import { FakeLiveKit, fakeStore, silentLog } from '../test/fakes.js';
import { StorageService } from '../services/storage.js';
import { EgressService } from '../services/egress.js';
import { RecordingService } from '../services/recordings.js';
import { IngressService } from '../services/ingress.js';
import { WebhookViewerService } from '../services/webhookViewer.js';
import { startTestPg, type TestPg } from '../test/pg.js';

/** Events must fall inside an existing monthly partition, so use the current time. */
const NOW_S = BigInt(Math.floor(Date.now() / 1000));
const CONN_ID = '00000000-0000-7000-8000-0000000000c1'; // same id FakeLiveKit / fakes use
let pg: TestPg;
let registry: ProjectRegistry;
let support: string;
let sales: string;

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
  const all = await registry.all();
  support = all.find((p) => p.slug === 'support')!.id;
  sales = all.find((p) => p.slug === 'sales')!.id;
});
afterAll(() => pg?.stop());

describe('migrations (R12)', () => {
  it('re-running is a no-op', async () => {
    await expect(migrate(pg.url('console_migrate'))).resolves.toContain('0001_foundation.sql');
  });

  it('fails when an applied migration was edited', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mig-'));
    await cp(MIGRATIONS_DIR, dir, { recursive: true });
    await appendFile(path.join(dir, '0001_foundation.sql'), '\n-- edited\n');
    await expect(migrate(pg.url('console_migrate'), undefined, dir)).rejects.toThrow(
      /changed after it was applied/,
    );
  });

  it('bootstrap sets the room prefix and keycloak group', async () => {
    const p = (await registry.all()).find((x) => x.slug === 'support')!;
    expect(p.roomPrefix).toBe('support--');
    expect(p.keycloakGroup).toBe('/projects/support');
  });
});

describe('row-level security (doc/08 §4)', () => {
  beforeAll(async () => {
    await pg.dbs.systemPool.query(
      `INSERT INTO room_sessions (project_id, connection_id, room_sid, room_name, started_at)
       VALUES ($1, $3, 'RM_rls_a', 'support--a', now()), ($2, $3, 'RM_rls_b', 'sales--b', now())`,
      [support, sales, CONN_ID],
    );
  });

  const names = (rows: { rows: Array<Record<string, unknown>> }) =>
    rows.rows.map((r) => r.room_name).sort();
  const q = sql`SELECT room_name FROM room_sessions WHERE room_sid LIKE 'RM_rls_%'`;

  it('a project member only sees its own rows', async () => {
    const res = await scoped(pg.dbs.app, { projectIds: [support], isPlatformAdmin: false }, (tx) =>
      tx.execute(q),
    );
    expect(names(res)).toEqual(['support--a']);
  });

  it('no scope → nothing', async () => {
    expect(names(await pg.dbs.app.execute(q))).toEqual([]);
  });

  it('platform admin sees all', async () => {
    const res = await scoped(pg.dbs.app, { projectIds: [], isPlatformAdmin: true }, (tx) =>
      tx.execute(q),
    );
    expect(names(res)).toEqual(['sales--b', 'support--a']);
  });

  it('the app role cannot write history directly', async () => {
    await expect(
      pg.dbs.appPool.query(`UPDATE room_sessions SET room_name = 'x' WHERE room_sid = 'RM_rls_a'`),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('Phase 2 tables are isolated per project (0002, doc/08 §4)', () => {
  // One row per project in every new project-owned table, then read them back as each project.
  beforeAll(async () => {
    const db = pg.dbs.systemPool;
    for (const [pid, tag] of [
      [support, 'a'],
      [sales, 'b'],
    ] as const) {
      const st = await db.query<{ id: string }>(
        `INSERT INTO storage_targets (project_id, name, bucket, credentials_ref)
         VALUES ($1, 'rls-${tag}', 'b', 'S3_${tag}') RETURNING id`,
        [pid],
      );
      await db.query(
        `INSERT INTO egress_presets (project_id, name, type) VALUES ($1, 'rls-${tag}', 'room_composite')`,
        [pid],
      );
      await db.query(
        `INSERT INTO egress_jobs (egress_id, project_id, type, status) VALUES ('EG_rls_${tag}', $1, 'room_composite', 'EGRESS_ACTIVE')`,
        [pid],
      );
      await db.query(
        `INSERT INTO recordings (project_id, egress_id, storage_target_id, object_key)
         VALUES ($1, 'EG_rls_${tag}', $2, 'rls-${tag}.mp4')`,
        [pid, st.rows[0]!.id],
      );
      await db.query(
        `INSERT INTO ingress_items (ingress_id, project_id, name, type, room_name) VALUES ('IN_rls_${tag}', $1, 'rls-${tag}', 'rtmp', 'r')`,
        [pid],
      );
      await db.query(
        `INSERT INTO sip_ownership (resource_id, resource_type, project_id) VALUES ('ST_rls_${tag}', 'inbound_trunk', $1)`,
        [pid],
      );
      await db.query(
        `INSERT INTO sip_calls (project_id, sip_call_id, direction, status) VALUES ($1, 'SCL_rls_${tag}', 'inbound', 'active')`,
        [pid],
      );
      await db.query(
        `INSERT INTO agent_definitions (project_id, agent_name) VALUES ($1, 'rls-${tag}')`,
        [pid],
      );
      await db.query(
        `INSERT INTO usage_snapshots (project_id, bucket_start) VALUES ($1, '2001-01-01')`,
        [pid],
      );
      await db.query(
        `INSERT INTO wide_events (project_id, type, ts_start, ts_end, identity) VALUES ($1, 'rls.test', now(), now(), 'rls-${tag}')`,
        [pid],
      );
    }
  });

  const TABLES = [
    'storage_targets',
    'egress_presets',
    'egress_jobs',
    'recordings',
    'ingress_items',
    'sip_ownership',
    'sip_calls',
    'agent_definitions',
    'usage_snapshots',
    'wide_events',
  ];

  it.each(TABLES)('%s: a member sees only its project, no scope sees nothing', async (table) => {
    const q = sql.raw(`SELECT DISTINCT project_id::text AS p FROM ${table}`);
    const mine = await scoped(pg.dbs.app, { projectIds: [support], isPlatformAdmin: false }, (tx) =>
      tx.execute<{ p: string }>(q),
    );
    expect(mine.rows.map((r) => r.p)).toEqual([support]);
    expect((await pg.dbs.app.execute(q)).rows).toEqual([]);
  });

  it('the app role cannot write derived data (calls, usage)', async () => {
    await expect(pg.dbs.appPool.query(`UPDATE sip_calls SET status = 'x'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(pg.dbs.appPool.query(`DELETE FROM usage_snapshots`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it('wide_events has monthly partitions and can be dropped by retention', async () => {
    const parts = await pg.dbs.systemPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
       WHERE p.relname = 'wide_events'`,
    );
    expect(Number(parts.rows[0]!.n)).toBeGreaterThanOrEqual(4);
  });
});

describe('audit_log is append-only', () => {
  it('app and jobs roles can insert but never update or delete', async () => {
    const audit = new AuditWriter(pg.dbs.system, silentLog);
    await audit.write({
      actor: systemActor('test'),
      projectId: support,
      action: 'test.action',
      result: 'success',
      details: { apiSecret: 's3cr3t', n: 1 },
    });
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT details FROM audit_log WHERE action = 'test.action'`,
    );
    expect(rows[0].details).toEqual({ apiSecret: '[redacted]', n: 1 });
    for (const pool of [pg.dbs.appPool, pg.dbs.systemPool]) {
      await expect(pool.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(pool.query(`DELETE FROM audit_log`)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('webhook pipeline (P1-09)', () => {
  const pipeline = () =>
    new WebhookPipeline(pg.dbs.systemPool, registry, new FakeLiveKit(), silentLog);
  const room = new Room({ sid: 'RM_wh', name: 'support--ticket-9', creationTime: NOW_S });
  const ev = (id: string, event: string, extra: Partial<WebhookEvent> = {}) =>
    sdk(new WebhookEvent({ id, event, room, createdAt: NOW_S + 10n, ...extra }));

  it('stores, maps to the project, builds history and dedupes', async () => {
    const p = pipeline();
    const joined = ev('EV_2', 'participant_joined', {
      participant: new ParticipantInfo({
        sid: 'PA_9',
        identity: '0193f001-0000-7000-8000-000000000009',
        kind: ParticipantInfo_Kind.AGENT,
      }),
    });
    expect((await p.ingest(CONN_ID, ev('EV_1', 'room_started'), {})).status).toBe('stored');
    expect((await p.ingest(CONN_ID, joined, {})).status).toBe('stored');
    expect((await p.ingest(CONN_ID, joined, {})).status).toBe('duplicate');

    const { rows: errs } = await pg.dbs.systemPool.query(
      `SELECT event, error FROM webhook_events WHERE event_id IN ('EV_1', 'EV_2') AND error IS NOT NULL`,
    );
    expect(errs).toEqual([]);
    const { rows: rs } = await pg.dbs.systemPool.query(
      `SELECT * FROM room_sessions WHERE room_sid = 'RM_wh'`,
    );
    expect(rs[0]).toMatchObject({ project_id: support, peak_participants: 1, has_agent: true });
    const { rows: ps } = await pg.dbs.systemPool.query(
      `SELECT * FROM participant_sessions WHERE participant_sid = 'PA_9'`,
    );
    expect(ps[0]).toMatchObject({ kind: 'agent', kc_sub: '0193f001-0000-7000-8000-000000000009' });

    await p.ingest(CONN_ID, ev('EV_3', 'room_finished'), {});
    const { rows: done } = await pg.dbs.systemPool.query(
      `SELECT r.ended_reason, p.left_reason FROM room_sessions r JOIN participant_sessions p ON p.room_session_id = r.id WHERE r.room_sid = 'RM_wh'`,
    );
    expect(done[0]).toEqual({ ended_reason: 'finished', left_reason: 'reconciled' });
  });

  it('tracks egress state from webhooks without copying the request (P2 M0)', async () => {
    const p = pipeline();
    const info = (status: EgressStatus, extra: Partial<EgressInfo> = {}) =>
      new EgressInfo({
        egressId: 'EG_wh_1',
        roomName: 'support--ticket-9',
        status,
        startedAt: NOW_S * 1_000_000_000n, // LiveKit sends nanoseconds
        request: {
          case: 'roomComposite',
          value: new RoomCompositeEgressRequest({ roomName: 'support--ticket-9' }),
        },
        ...extra,
      });
    await p.ingest(
      CONN_ID,
      ev('EV_EG1', 'egress_started', { egressInfo: info(EgressStatus.EGRESS_ACTIVE) }),
      {},
    );
    await p.ingest(
      CONN_ID,
      ev('EV_EG2', 'egress_ended', {
        egressInfo: info(EgressStatus.EGRESS_FAILED, {
          error: 'upload failed',
          endedAt: (NOW_S + 60n) * 1_000_000_000n,
        }),
      }),
      {},
    );
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT project_id, room_name, type, status, error, request, started_at, ended_at FROM egress_jobs WHERE egress_id = 'EG_wh_1'`,
    );
    expect(rows[0]).toMatchObject({
      project_id: support,
      room_name: 'ticket-9',
      type: 'room_composite',
      status: 'EGRESS_FAILED',
      error: 'upload failed',
      request: {},
    });
    expect((rows[0].ended_at as Date).getTime() - (rows[0].started_at as Date).getTime()).toBe(
      60_000,
    );
  });

  it('a room without a known prefix is stored unassigned', async () => {
    const r = await pipeline().ingest(
      CONN_ID,
      sdk(
        new WebhookEvent({
          id: 'EV_x',
          event: 'room_started',
          room: new Room({ sid: 'RM_x', name: 'loose' }),
        }),
      ),
      {},
    );
    expect(r).toMatchObject({ status: 'stored', projectId: null });
  });
});

describe('reconcile-rooms (P1-10)', () => {
  it('closes sessions whose room is gone and opens live rooms we missed', async () => {
    await pg.dbs.systemPool.query(
      `INSERT INTO room_sessions (project_id, connection_id, room_sid, room_name, started_at) VALUES ($1, $2, 'RM_gone', 'support--gone', now())`,
      [support, CONN_ID],
    );
    // FakeLiveKit reports support--r1 (RM_support) and sales--r1 (RM_sales) as live.
    const res = await reconcileRooms({
      pool: pg.dbs.systemPool,
      registry,
      livekit: new FakeLiveKit(),
      log: silentLog,
    });
    expect(res.opened).toBe(2);
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT ended_reason FROM room_sessions WHERE room_sid = 'RM_gone'`,
    );
    expect(rows[0].ended_reason).toBe('reconciled');
  });
});

describe('sessions history (P1-13)', () => {
  const ids = [1, 2, 3].map((n) => `0193f002-0000-7000-8000-00000000000${n}`);
  const base = Date.now() - 3 * 3600_000;
  const at = (min: number) => new Date(base + min * 60_000).toISOString();
  const viewer = actorFromClaims(
    {
      sub: 'u-hist',
      name: 'Hist',
      groups: ['/projects/support'],
      resource_access: { 'livekit-console': { roles: ['viewer'] } },
    },
    { via: 'web', roleClientId: 'livekit-console' },
  );
  // Other suites share this DB; only look at the window holding this suite's own rows.
  const win = { from: at(-1), to: at(35) };
  let svc: SessionService;
  let ctx: ProjectContext;
  let salesCtx: ProjectContext;

  beforeAll(async () => {
    svc = new SessionService(pg.dbs.app, new AuditWriter(pg.dbs.system, silentLog));
    ctx = await registry.resolveForActor(systemActor('test'), 'support');
    salesCtx = await registry.resolveForActor(systemActor('test'), 'sales');
    const q = pg.dbs.systemPool;
    for (const [i, id] of ids.entries()) {
      await q.query(
        `INSERT INTO room_sessions (id, project_id, connection_id, room_sid, room_name, started_at, ended_at,
           ended_reason, peak_participants, has_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'finished', $8, $9)`,
        [
          id,
          support,
          CONN_ID,
          `RM_h${i}`,
          `support--hist-${i}`,
          at(i * 10),
          at(i * 10 + 5),
          i + 1,
          i === 2,
        ],
      );
    }
    await q.query(
      `INSERT INTO room_sessions (id, project_id, connection_id, room_sid, room_name, started_at)
       VALUES ('0193f002-0000-7000-8000-0000000000aa', $1, $2, 'RM_hs', 'sales--x', $3)`,
      [sales, CONN_ID, at(0)],
    );
    await q.query(
      `INSERT INTO participant_sessions (id, project_id, room_session_id, participant_sid, identity, name, kind,
         joined_at, left_at, left_reason)
       VALUES ('0193f003-0000-7000-8000-000000000001', $1, $2, 'PA_h1', 'sara', '=cmd()', 'standard', $3, $4, 'aborted')`,
      [support, ids[0], at(1), at(3)],
    );
    await q.query(
      `INSERT INTO track_events (project_id, participant_session_id, room_session_id, track_sid, source, event, at)
       VALUES ($1, '0193f003-0000-7000-8000-000000000001', $2, 'TR_1', 'microphone', 'published', $3)`,
      [support, ids[0], at(2)],
    );
  });

  it('lists newest first with keyset pagination and project isolation', async () => {
    const first = await svc.list(viewer, ctx, { ...win, limit: 2 });
    expect(first.items.map((s) => s.id)).toEqual([ids[2], ids[1]]);
    expect(first.items[0]).toMatchObject({ room: 'hist-2', hasAgent: true, durationSeconds: 300 });
    expect(first.nextCursor).not.toBeNull();
    const second = await svc.list(viewer, ctx, { ...win, limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((s) => s.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
    // sales' own session never shows up in support's list
    const all = await svc.list(viewer, ctx, { ...win, limit: 50 });
    expect(all.items.every((s) => !s.room.startsWith('sales'))).toBe(true);
  });

  it('filters by identity, flag and room', async () => {
    expect(
      (await svc.list(viewer, ctx, { ...win, limit: 50, identity: 'sara' })).items.map((s) => s.id),
    ).toEqual([ids[0]]);
    expect(
      (await svc.list(viewer, ctx, { ...win, limit: 50, has: 'agent' })).items.map((s) => s.id),
    ).toEqual([ids[2]]);
    expect(
      (await svc.list(viewer, ctx, { ...win, limit: 50, room: 'hist-1' })).items.map((s) => s.id),
    ).toEqual([ids[1]]);
  });

  it('builds a unified timeline with aborted participants', async () => {
    const d = await svc.get(viewer, ctx, ids[0]!);
    expect(d.aborted).toBe(1);
    expect(d.timeline.map((e) => e.type)).toEqual([
      'room.started',
      'participant.joined',
      'track.published',
      'participant.aborted',
      'room.finished',
    ]);
  });

  it("another project's session is 404, and invalid ids are 404", async () => {
    await expect(
      svc.get(viewer, ctx, '0193f002-0000-7000-8000-0000000000aa'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(svc.get(viewer, salesCtx, ids[0]!)).rejects.toMatchObject({ status: 404 });
    await expect(svc.get(viewer, ctx, 'nope')).rejects.toMatchObject({ status: 404 });
  });

  it('exports CSV with formula cells neutralised, and audits it', async () => {
    const out = await svc.export(viewer, ctx, ids[0]!, 'csv');
    expect(out.body.split('\r\n')[0]).toBe(
      '"time","event","identity","name","kind","source","detail"',
    );
    expect(out.body).toContain(`"'=cmd()"`);
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT result FROM audit_log WHERE action = 'session.export' AND actor_sub = 'u-hist'`,
    );
    expect(rows).toEqual([{ result: 'success' }]);
  });
});

describe('audit log reading (P1-16)', () => {
  const claims = (role: string) => ({
    sub: `u-audit-${role}`,
    name: role,
    groups: ['/projects/support'],
    resource_access: { 'livekit-console': { roles: [role] } },
  });
  const opts = { via: 'web' as const, roleClientId: 'livekit-console' };
  const admin = actorFromClaims(claims('admin'), opts);
  const viewer = actorFromClaims(claims('viewer'), opts);
  let svc: AuditLogService;
  let ctx: ProjectContext;

  beforeAll(async () => {
    const writer = new AuditWriter(pg.dbs.system, silentLog);
    svc = new AuditLogService(pg.dbs.app, writer);
    ctx = await registry.resolveForActor(systemActor('test'), 'support');
    for (const [action, result] of [
      ['room.create', 'success'],
      ['room.end', 'success'],
      ['participant.remove', 'denied'],
    ] as const) {
      await writer.write({ actor: admin, projectId: ctx.id, action, result });
      // Rows written in the same millisecond tie on `at`, and the uuid tiebreak is random.
      await new Promise((r) => setTimeout(r, 5));
    }
  });

  it('is denied to roles without audit:read, and the denial is itself audited', async () => {
    await expect(svc.list(viewer, ctx, { limit: 10 })).rejects.toMatchObject({ status: 403 });
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT result FROM audit_log WHERE action = 'audit.list' AND actor_sub = $1`,
      [viewer.sub],
    );
    expect(rows).toEqual([{ result: 'denied' }]);
  });

  it('lists newest first and filters by action prefix and result', async () => {
    const all = await svc.list(admin, ctx, { limit: 50, actor: admin.sub });
    expect(all.items.map((e) => e.action).slice(0, 3)).toEqual([
      'participant.remove',
      'room.end',
      'room.create',
    ]);
    const rooms = await svc.list(admin, ctx, { limit: 50, actor: admin.sub, action: 'room.' });
    expect(rooms.items.map((e) => e.action)).toEqual(['room.end', 'room.create']);
    const denied = await svc.list(admin, ctx, { limit: 50, actor: admin.sub, result: 'denied' });
    expect(denied.items.map((e) => e.action)).toEqual(['participant.remove']);
  });

  it('paginates with a keyset cursor', async () => {
    const a = await svc.list(admin, ctx, { limit: 2, actor: admin.sub });
    expect(a.items).toHaveLength(2);
    const b = await svc.list(admin, ctx, { limit: 2, actor: admin.sub, cursor: a.nextCursor! });
    expect(b.items[0]?.action).toBe('room.create');
  });

  it('exports CSV and audits the export', async () => {
    const out = await svc.export(admin, ctx, { limit: 50, actor: admin.sub }, 'csv');
    expect(out.body).toContain('"room.create"');
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT result FROM audit_log WHERE action = 'audit.export' AND actor_sub = $1`,
      [admin.sub],
    );
    expect(rows).toEqual([{ result: 'success' }]);
  });
});

describe('where is (P1-14)', () => {
  const claims = {
    sub: 'u-where',
    name: 'Where',
    groups: ['/projects/support'],
    resource_access: { 'livekit-console': { roles: ['viewer'] } },
  };
  const viewer = actorFromClaims(claims, { via: 'web', roleClientId: 'livekit-console' });

  it("finds today's history by identity, name or phone, scoped to the project", async () => {
    const ctx = await registry.resolveForActor(systemActor('test'), 'support');
    const sessionId = '0193f002-0000-7000-8000-0000000000b1';
    const q = pg.dbs.systemPool;
    await q.query(
      `INSERT INTO room_sessions (id, project_id, connection_id, room_sid, room_name, started_at)
       VALUES ($1, $2, $3, 'RM_where', 'support--where-room', now() - interval '1 hour')`,
      [sessionId, support, CONN_ID],
    );
    for (const [i, proj, ident, name, sip] of [
      [1, support, 'maria', 'Maria Gomez', null],
      [2, support, 'caller-9', null, '+201001234567'],
      [3, sales, 'maria-sales', 'Maria Other', null],
    ] as const) {
      await q.query(
        `INSERT INTO participant_sessions (id, project_id, room_session_id, participant_sid, identity, name, kind, joined_at, sip_from)
         VALUES ($1, $2, $3, $4, $5, $6, 'standard', now() - interval '50 minutes', $7)`,
        [`0193f003-0000-7000-8000-0000000000c${i}`, proj, sessionId, `PA_w${i}`, ident, name, sip],
      );
    }
    const rooms = new RoomService({
      livekit: new FakeLiveKit(),
      audit: new AuditWriter(pg.dbs.system, silentLog),
    });
    const svc = new WhereIsService(pg.dbs.app, rooms, new AuditWriter(pg.dbs.system, silentLog));
    const byName = await svc.search(viewer, ctx, 'gomez');
    expect(byName.today.map((r) => r.identity)).toEqual(['maria']);
    expect(byName.today[0]?.room).toBe('where-room');
    const byPhone = await svc.search(viewer, ctx, '1001234');
    expect(byPhone.today.map((r) => r.identity)).toEqual(['caller-9']);
    // "maria" also exists in sales, which this project must never see
    const both = await svc.search(viewer, ctx, 'maria');
    expect(both.today.map((r) => r.identity)).toEqual(['maria']);
  });
});

describe('overview (P1-15)', () => {
  const viewer = actorFromClaims(
    {
      sub: 'u-over',
      name: 'Over',
      groups: ['/projects/support'],
      resource_access: { 'livekit-console': { roles: ['viewer'] } },
    },
    { via: 'web', roleClientId: 'livekit-console' },
  );

  it('counts concurrent participants per bucket and never includes other projects', async () => {
    const ctx = await registry.resolveForActor(systemActor('test'), 'support');
    const sessionId = '0193f002-0000-7000-8000-0000000000d1';
    const q = pg.dbs.systemPool;
    const rooms = new RoomService({
      livekit: new FakeLiveKit(),
      audit: new AuditWriter(pg.dbs.system, silentLog),
    });
    const svc = new OverviewService(pg.dbs.app, rooms, new AuditWriter(pg.dbs.system, silentLog));
    // other suites share this DB, so compare against a baseline instead of an absolute number
    const last = (s: Awaited<ReturnType<typeof svc.series>>) => s.points.at(-1)?.participants ?? 0;
    const before = last(await svc.series(viewer, ctx, '1h'));
    await q.query(
      `INSERT INTO room_sessions (id, project_id, connection_id, room_sid, room_name, started_at)
       VALUES ($1, $2, $3, 'RM_over', 'support--over', now() - interval '30 minutes')`,
      [sessionId, support, CONN_ID],
    );
    // two support participants still connected, one sales participant that must not count
    for (const [i, proj] of [support, support, sales].entries()) {
      await q.query(
        `INSERT INTO participant_sessions (id, project_id, room_session_id, participant_sid, identity, kind, joined_at)
         VALUES ($1, $2, $3, $4, $5, 'standard', now() - interval '20 minutes')`,
        [`0193f003-0000-7000-8000-0000000000e${i}`, proj, sessionId, `PA_o${i}`, `over-${i}`],
      );
    }
    const s = await svc.series(viewer, ctx, '1h');
    expect(s.points.length).toBeGreaterThan(30);
    // +2: the two support participants; the sales one must not count
    expect(last(s) - before).toBe(2);
    const o = await svc.get(viewer, ctx);
    expect(o.health.livekit).toBe('ok');
    expect(o.health.nodes).toBeNull();
    expect(o.kpis.roomsWithSip).toBeGreaterThanOrEqual(0);
  });
});

describe('deprovision poll cursor (P1-17)', () => {
  it('starts from now, then only handles newer events and advances the cursor', async () => {
    const sub = '0193f001-0000-7000-8000-0000000000f1';
    const t0 = Date.now();
    let events: Array<{
      time: number;
      operationType: string;
      resourceType: string;
      resourcePath: string;
      representation?: string;
    }> = [];
    const seenSince: number[] = [];
    const deleted: string[] = [];
    const dep = new Deprovisioner({
      pool: pg.dbs.systemPool,
      registry,
      livekit: new FakeLiveKit(),
      sessions: {
        deleteBy: async (m: { sub?: string }) => (deleted.push(m.sub ?? ''), 0),
      } as never,
      audit: new AuditWriter(pg.dbs.system, silentLog),
      keycloak: {
        getUser: async () => null,
        userEvents: async (since: number) => (
          seenSince.push(since),
          events.filter((e) => e.time > since)
        ),
      },
      log: silentLog,
    });
    expect(await dep.pollEvents(t0)).toEqual([]);
    expect(seenSince).toEqual([t0]);
    events = [
      {
        time: t0 + 5,
        operationType: 'UPDATE',
        resourceType: 'USER',
        resourcePath: `users/${sub}`,
        representation: '{"enabled":false}',
      },
    ];
    expect(await dep.pollEvents(t0 + 10)).toEqual([sub]);
    expect(deleted).toEqual([sub]);
    // same event again: the cursor moved past it
    expect(await dep.pollEvents(t0 + 20)).toEqual([]);
    expect(seenSince[2]).toBe(t0 + 5);
  });
});

describe('media services against Postgres (P2 M1)', () => {
  const admin = actorFromClaims(
    {
      sub: 'u-media',
      name: 'Media',
      groups: ['/projects/support'],
      resource_access: { 'livekit-console': { roles: ['admin'] } },
    },
    { via: 'web', roleClientId: 'livekit-console' },
  );
  let ctx: ProjectContext;
  let storage: StorageService;
  let egress: EgressService;
  let recordings: RecordingService;
  let ingress: IngressService;
  let webhooks: WebhookViewerService;
  let pipeline: WebhookPipeline;
  const livekit = new FakeLiveKit();

  beforeAll(async () => {
    const audit = new AuditWriter(pg.dbs.system, silentLog);
    ctx = await registry.resolveForActor(admin, 'support');
    pipeline = new WebhookPipeline(pg.dbs.systemPool, registry, livekit, silentLog);
    storage = new StorageService(pg.dbs.app, fakeStore, audit);
    egress = new EgressService({ db: pg.dbs.app, livekit, storage, store: fakeStore, audit });
    recordings = new RecordingService(pg.dbs.app, storage, fakeStore, audit);
    ingress = new IngressService(pg.dbs.app, livekit, audit);
    webhooks = new WebhookViewerService(pg.dbs.app, pipeline, audit);
  });

  it('records to a storage target and turns the finished egress into a recording', async () => {
    const t = await storage.create(admin, ctx, {
      name: 'seaweed',
      bucket: 'recordings',
      endpoint: 'http://127.0.0.1:59000',
      forcePathStyle: true,
      pathPrefix: 'support',
      credentialsRef: 'DEV_S3',
    });
    await expect(
      storage.create(admin, ctx, { name: 'seaweed', bucket: 'other', credentialsRef: 'DEV_S3' }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    expect((await storage.list(admin, ctx)).map((x) => x.name)).toContain('seaweed');

    const job = await egress.start(admin, ctx, {
      type: 'room_composite',
      room: 'r1',
      output: { storageTargetId: t.id, streamUrls: ['rtmp://yt.invalid/live/STREAMKEY'] },
    });
    expect(job).toMatchObject({ egressId: 'EG_1', room: 'r1', storageTargetId: t.id });
    expect(job.streams).toEqual(['rtmp://yt.invalid/live/****']);
    const { rows } = await pg.dbs.systemPool.query<{ request: Record<string, unknown> }>(
      `SELECT request FROM egress_jobs WHERE egress_id = 'EG_1'`,
    );
    const stored = JSON.stringify(rows[0]!.request);
    expect(stored).not.toContain('STREAMKEY');
    const filepath = rows[0]!.request['filepath'] as string;
    expect(filepath).toMatch(/^support\/r1\/.+\.mp4$/);

    await pipeline.ingest(
      CONN_ID,
      sdk(
        new WebhookEvent({
          id: 'EV_REC_1',
          event: 'egress_ended',
          createdAt: NOW_S + 20n,
          egressInfo: new EgressInfo({
            egressId: 'EG_1',
            roomName: 'support--r1',
            status: EgressStatus.EGRESS_COMPLETE,
            endedAt: (NOW_S + 20n) * 1_000_000_000n,
            fileResults: [
              new FileInfo({ filename: filepath, duration: 5_000_000_000n, size: 1234n }),
            ],
          }),
        }),
      ),
      {},
    );
    const [rec] = await recordings.list(admin, ctx, { room: 'r1', limit: 10 });
    expect(rec).toMatchObject({
      room: 'r1',
      objectKey: filepath,
      durationMs: 5000,
      sizeBytes: 1234,
    });
    expect(rec!.expiresAt).not.toBeNull();
    expect((await egress.list(admin, ctx, { status: 'ended', limit: 10 }))[0]).toMatchObject({
      egressId: 'EG_1',
      status: 'EGRESS_COMPLETE',
    });

    const url = await recordings.url(admin, ctx, rec!.id, 'download');
    expect(url.url).toMatch(/^https:\/\//);

    // A target in use cannot be removed; a held recording cannot be deleted.
    await expect(storage.remove(admin, ctx, t.id)).rejects.toMatchObject({ kind: 'conflict' });
    await recordings.setLegalHold(admin, ctx, rec!.id, true);
    await expect(recordings.remove(admin, ctx, rec!.id)).rejects.toMatchObject({
      kind: 'conflict',
    });
    await recordings.setLegalHold(admin, ctx, rec!.id, false);
    await recordings.remove(admin, ctx, rec!.id);
    expect((await recordings.list(admin, ctx, { limit: 10 })).map((r) => r.id)).not.toContain(
      rec!.id,
    );
    // The deleted recording stays as history, so the target stays too.
    await expect(storage.remove(admin, ctx, t.id)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('keeps ingress per project and never stores the stream key', async () => {
    const created = await ingress.create(admin, ctx, {
      name: 'cam',
      type: 'rtmp',
      room: 'r1',
      participantIdentity: 'cam',
    });
    expect(created.streamKey).toBe('secret-key');
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT * FROM ingress_items WHERE ingress_id = 'IN_1'`,
    );
    expect(JSON.stringify(rows)).not.toContain('secret-key');
    // FakeLiveKit lists no ingress: the row shows as missing rather than disappearing.
    expect((await ingress.list(admin, ctx))[0]).toMatchObject({
      ingressId: 'IN_1',
      status: 'MISSING',
    });
    const rotated = await ingress.rotate(admin, ctx, 'IN_1');
    expect(rotated.streamKey).toBe('secret-key');
    await ingress.remove(admin, ctx, 'IN_1');
    // Other suites share this DB: only this ingress must be gone.
    expect((await ingress.list(admin, ctx)).map((i) => i.ingressId)).not.toContain('IN_1');
  });

  it('sends a test webhook through the pipeline and shows it', async () => {
    const t = await webhooks.sendTest(admin, ctx);
    expect(t).toMatchObject({
      event: 'console_test',
      room: 'webhook-test',
      test: true,
      error: null,
    });
    const list = await webhooks.list(admin, ctx, {
      event: 'console_test',
      errorsOnly: false,
      limit: 5,
    });
    expect(list.map((e) => e.id)).toContain(t.id);
    expect((await webhooks.status(admin, ctx)).lastHourCount).toBeGreaterThan(0);
  });

  it('reconcile-egress closes jobs LiveKit no longer knows', async () => {
    await pg.dbs.systemPool.query(
      `INSERT INTO egress_jobs (egress_id, project_id, room_name, type, status, updated_at)
       VALUES ('EG_lost', $1, 'r1', 'room_composite', 'EGRESS_ACTIVE', now() - interval '10 minutes')`,
      [support],
    );
    const res = await reconcileEgress({
      pool: pg.dbs.systemPool,
      registry,
      livekit,
      log: silentLog,
    });
    expect(res.closed).toBeGreaterThanOrEqual(1);
    const { rows } = await pg.dbs.systemPool.query(
      `SELECT status, ended_at FROM egress_jobs WHERE egress_id = 'EG_lost'`,
    );
    expect(rows[0]).toMatchObject({ status: 'EGRESS_LOST' });
    expect(rows[0].ended_at).not.toBeNull();
  });
});
