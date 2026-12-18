import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import type { Logger } from 'pino';
import {
  EXPLORER_FIELDS,
  explorerQuerySchema,
  savedViewInputSchema,
  type ExplorerField,
  type ExplorerFilter,
  type ExplorerQuery,
  type ExplorerResult,
  type SavedViewDto,
  type SavedViewInput,
  type WideEventDto,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

// ───────────── Explorer query builder (P2-12) ─────────────

/**
 * Field → SQL expression. Only names from EXPLORER_FIELDS reach here (the schema enum), and the
 * attr key is a literal from that whitelist, never user text (R13-style).
 */
export function fieldExpr(f: ExplorerField): SQL {
  switch (f) {
    case 'room':
      return sql.raw('room_name');
    case 'identity':
    case 'kind':
    case 'status':
    case 'duration_ms':
      return sql.raw(f);
    default:
      if (EXPLORER_FIELDS[f] !== 'attr') throw new Error(`unknown field ${String(f)}`);
      if (!/^[a-z_]+$/.test(f)) throw new Error('bad attr key');
      return sql.raw(`(attrs->>'${f}')`);
  }
}

const numeric = (e: SQL) => sql`(${e})::numeric`;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export function filterSql(f: ExplorerFilter): SQL {
  const e = fieldExpr(f.field);
  const v = f.value;
  switch (f.op) {
    case 'exists':
      return sql`${e} IS NOT NULL`;
    case 'eq':
      return sql`${e} = ${String(v)}`;
    case 'neq':
      return sql`${e} IS DISTINCT FROM ${String(v)}`;
    case 'in': {
      const list = Array.isArray(v) ? v : [String(v)];
      return sql`${e} = ANY(${list}::text[])`;
    }
    case 'contains':
      return sql`${e} ILIKE ${'%' + escapeLike(String(v)) + '%'}`;
    case 'gt':
    case 'lt': {
      const n = Number(v);
      if (!Number.isFinite(n))
        throw new ServiceError('validation', 'Invalid request', 'Numeric value expected');
      return f.op === 'gt' ? sql`${numeric(e)} > ${n}` : sql`${numeric(e)} < ${n}`;
    }
  }
}

export function aggSql(agg: ExplorerQuery['agg'], field?: ExplorerField): SQL {
  if (!agg || agg === 'count') return sql`count(*)`;
  if (!field) throw new ServiceError('validation', 'Invalid request', `${agg} needs a field`);
  const e = fieldExpr(field);
  switch (agg) {
    case 'count_distinct':
      return sql`count(DISTINCT ${e})`;
    case 'avg':
      return sql`avg(${numeric(e)})`;
    case 'max':
      return sql`max(${numeric(e)})`;
    case 'sum':
      return sql`sum(${numeric(e)})`;
    case 'p50':
      return sql`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${numeric(e)})`;
    case 'p95':
      return sql`percentile_cont(0.95) WITHIN GROUP (ORDER BY ${numeric(e)})`;
  }
}

/** WHERE for one project, one type, one window, plus filters. */
export function whereSql(projectId: string, q: ReturnType<typeof explorerQuerySchema.parse>): SQL {
  const parts = [
    sql`project_id = ${projectId}`,
    sql`type = ${q.type}`,
    sql`ts_end >= ${q.from}::timestamptz`,
    sql`ts_end < ${q.to}::timestamptz`,
    ...q.filters.map(filterSql),
  ];
  return sql.join(parts, sql` AND `);
}

type EventRow = {
  id: string;
  type: string;
  ts_start: Date | string;
  ts_end: Date | string;
  duration_ms: string | number | null;
  room_name: string | null;
  identity: string | null;
  kind: string | null;
  status: string | null;
  trace_id: string | null;
  attrs: Record<string, unknown>;
};

const eventDto = (r: EventRow): WideEventDto => ({
  id: r.id,
  type: r.type,
  tsStart: new Date(r.ts_start).toISOString(),
  tsEnd: new Date(r.ts_end).toISOString(),
  durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
  room: r.room_name,
  identity: r.identity,
  kind: r.kind,
  status: r.status,
  traceId: r.trace_id,
  attrs: r.attrs,
});

/** Request and job events describe the Console itself: auditors only (doc/12 §4.6). */
const AUDIT_ONLY = new Set(['console.request', 'console.job']);
/** A runaway query must not hold a connection (doc/12 §4.6: Explorer < 2 s). */
const STATEMENT_TIMEOUT_MS = 5000;

type ViewRow = {
  id: string;
  name: string;
  query: SavedViewDto['query'];
  created_by_sub: string | null;
};

export class WideEventService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private async check(actor: Actor, p: ProjectContext, type: string, action: string) {
    await assertPermission(
      this.audit,
      actor,
      p.id,
      AUDIT_ONLY.has(type) ? 'audit:read' : 'events:read',
      action,
    );
  }

  async query(actor: Actor, p: ProjectContext, raw: ExplorerQuery): Promise<ExplorerResult> {
    const q = explorerQuerySchema.parse(raw);
    await this.check(actor, p, q.type, 'events.query');
    if (new Date(q.to) <= new Date(q.from))
      throw new ServiceError('validation', 'Invalid request', '"to" must be after "from"');
    const where = whereSql(p.id, q);
    const groupCols = q.groupBy.map((g, i) => sql`${fieldExpr(g)} AS ${sql.raw(`g${i}`)}`);
    const t0 = performance.now();
    const [groups, events] = await scoped(this.db, this.scope(actor, p), async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`));
      const agg = aggSql(q.agg, q.aggField);
      const g = await tx.execute<Record<string, string | number | null>>(
        q.groupBy.length
          ? sql`SELECT ${sql.join(groupCols, sql`, `)}, ${agg} AS value, count(*) AS n
                FROM wide_events WHERE ${where}
                GROUP BY ${sql.join(
                  q.groupBy.map((_, i) => sql.raw(`g${i}`)),
                  sql`, `,
                )}
                ORDER BY n DESC LIMIT ${q.limit}`
          : sql`SELECT ${agg} AS value, count(*) AS n FROM wide_events WHERE ${where}`,
      );
      const e = await tx.execute<EventRow>(
        sql`SELECT * FROM wide_events WHERE ${where} ORDER BY ts_end DESC LIMIT 50`,
      );
      return [g.rows, e.rows] as const;
    });
    return {
      groups: groups.map((r) => ({
        keys: Object.fromEntries(
          q.groupBy.map((f, i) => [f, r[`g${i}`] === null ? null : String(r[`g${i}`])]),
        ),
        value: r['value'] === null || r['value'] === undefined ? null : Number(r['value']),
        count: Number(r['n'] ?? 0),
      })),
      events: events.map(eventDto),
      tookMs: Math.round(performance.now() - t0),
    };
  }

  /** "Follow": newest events of a room or identity after a point in time (polled by the UI). */
  async tail(
    actor: Actor,
    p: ProjectContext,
    q: { room?: string | undefined; identity?: string | undefined; after?: string | undefined },
  ): Promise<WideEventDto[]> {
    await assertPermission(this.audit, actor, p.id, 'events:read', 'events.tail');
    if (!q.room && !q.identity)
      throw new ServiceError('validation', 'Invalid request', 'Follow a room or an identity');
    const conds = [
      sql`project_id = ${p.id}`,
      sql`type NOT IN ('console.request', 'console.job')`,
      sql`ts_end > ${q.after ?? new Date(Date.now() - 86_400_000).toISOString()}::timestamptz`,
    ];
    if (q.room) conds.push(sql`room_name = ${q.room}`);
    if (q.identity) conds.push(sql`identity = ${q.identity}`);
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<EventRow>(
        sql`SELECT * FROM wide_events WHERE ${sql.join(conds, sql` AND `)} ORDER BY ts_end DESC LIMIT 200`,
      ),
    );
    return res.rows.map(eventDto);
  }

  async get(actor: Actor, p: ProjectContext, id: string): Promise<WideEventDto> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<EventRow>(
        sql`SELECT * FROM wide_events WHERE project_id = ${p.id} AND id = ${id}::uuid LIMIT 1`,
      ),
    );
    const r = res.rows[0];
    await this.check(actor, p, r?.type ?? '', 'events.get');
    if (!r) throw notFound('Event');
    return eventDto(r);
  }

  // ───── Saved views ─────

  async views(actor: Actor, p: ProjectContext): Promise<SavedViewDto[]> {
    await assertPermission(this.audit, actor, p.id, 'events:read', 'events.view.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<ViewRow>(
        sql`SELECT * FROM saved_views WHERE project_id = ${p.id} AND scope = 'events' ORDER BY name`,
      ),
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      query: r.query,
      createdBy: r.created_by_sub,
    }));
  }

  async saveView(actor: Actor, p: ProjectContext, raw: SavedViewInput): Promise<SavedViewDto> {
    await assertPermission(this.audit, actor, p.id, 'events:read', 'events.view.create');
    const i = savedViewInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'events.view.create',
        target: { type: 'view', id: i.name },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<ViewRow>(sql`
              INSERT INTO saved_views (project_id, name, query, created_by_sub)
              VALUES (${p.id}, ${i.name}, ${JSON.stringify(i.query)}::jsonb, ${actor.sub}) RETURNING *`),
          );
          const r = res.rows[0]!;
          return { id: r.id, name: r.name, query: r.query, createdBy: r.created_by_sub };
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A view with this name exists');
          throw err;
        }
      },
    );
  }

  async deleteView(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'events:read', 'events.view.delete', {
      type: 'view',
      id,
    });
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'events.view.delete', target: { type: 'view', id } },
      async () => {
        const res = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM saved_views WHERE project_id = ${p.id} AND scope = 'events' AND id = ${id}::uuid`,
          ),
        );
        if (!res.rowCount) throw notFound('View');
      },
    );
  }
}

// ───────────── Builder job (P2-11, doc/12 §4.4) ─────────────

/** Late webhooks still land: each run re-reads this much before the cursor (inserts are idempotent). */
const LOOKBACK = "interval '10 minutes'";
/** Only months that have partitions (console_ensure_partitions keeps last month and ahead). */
const OLDEST = "date_trunc('month', now()) - interval '1 month'";
const traceIdSql = (roomSid: string) =>
  `substr(encode(sha256(('livekit-room:' || ${roomSid})::bytea), 'hex'), 1, 32)`;
const maskSql = (col: string) =>
  `CASE WHEN ${col} IS NULL THEN NULL WHEN length(${col}) <= 6 THEN '…' || right(${col}, 2) ELSE left(${col}, 3) || '…' || right(${col}, 4) END`;

/** Each source: one INSERT … SELECT with a deterministic id, so re-runs never duplicate. */
const SOURCES: Record<string, string> = {
  participant: `
    INSERT INTO wide_events (id, project_id, type, ts_start, ts_end, duration_ms, room_name, identity, kind, status, trace_id, attrs)
    SELECT md5('participant.session:' || ps.id)::uuid, ps.project_id,
           CASE WHEN ps.kind = 'agent' THEN 'agent.session' ELSE 'participant.session' END,
           ps.joined_at, ps.left_at, (extract(epoch FROM ps.left_at - ps.joined_at) * 1000)::bigint,
           substr(rs.room_name, length(p.room_prefix) + 1), ps.identity, ps.kind, ps.left_reason,
           ${traceIdSql('rs.room_sid')},
           jsonb_strip_nulls(jsonb_build_object(
             'room_sid', rs.room_sid, 'participant_sid', ps.participant_sid, 'name', ps.name,
             'left_reason', ps.left_reason, 'user_id', ps.kc_sub,
             'rejoin_index', r.idx, 'is_rejoin', r.idx > 0,
             'time_since_previous_leave_s', extract(epoch FROM ps.joined_at - r.prev_left)::int,
             'joined_after_room_start_s', extract(epoch FROM ps.joined_at - rs.started_at)::int,
             'tracks_published', t.n, 'has_audio', coalesce(t.a, false), 'has_video', coalesce(t.v, false),
             'agent_name', ps.attributes->>'lk.agent.name',
             'sip_call_id', ps.attributes->>'sip.callID', 'sip_trunk_id', ps.attributes->>'sip.trunkID',
             'sip_from', ${maskSql('ps.sip_from')}, 'sip_to', ${maskSql('ps.sip_to')},
             'span_id', substr(encode(sha256(('participant:' || ps.participant_sid)::bytea), 'hex'), 1, 16)))
    FROM participant_sessions ps
    JOIN room_sessions rs ON rs.id = ps.room_session_id
    JOIN projects p ON p.id = ps.project_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS idx, max(x.left_at) AS prev_left FROM participant_sessions x
      WHERE x.room_session_id = ps.room_session_id AND x.identity = ps.identity AND x.joined_at < ps.joined_at
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE te.event = 'published')::int AS n,
             bool_or(te.kind = 'audio' AND te.event = 'published') AS a,
             bool_or(te.kind = 'video' AND te.event = 'published') AS v
      FROM track_events te WHERE te.participant_session_id = ps.id
    ) t ON true
    WHERE ps.left_at IS NOT NULL AND ps.left_at > greatest($1::timestamptz - ${LOOKBACK}, ${OLDEST})
    ON CONFLICT DO NOTHING`,
  room: `
    INSERT INTO wide_events (id, project_id, type, ts_start, ts_end, duration_ms, room_name, status, trace_id, attrs)
    SELECT md5('room.session:' || rs.id)::uuid, rs.project_id, 'room.session', rs.started_at, rs.ended_at,
           (extract(epoch FROM rs.ended_at - rs.started_at) * 1000)::bigint,
           substr(rs.room_name, length(p.room_prefix) + 1), rs.ended_reason, ${traceIdSql('rs.room_sid')},
           jsonb_strip_nulls(jsonb_build_object(
             'room_sid', rs.room_sid, 'ended_reason', rs.ended_reason,
             'participants_peak', rs.peak_participants, 'participants_unique', c.uniq,
             'connections_total', c.total, 'connections_aborted', c.aborted, 'connections_rejoins', c.total - c.uniq,
             'abort_rate', CASE WHEN c.total > 0 THEN round(c.aborted::numeric / c.total, 3) END,
             'has_recording', rs.has_recording, 'has_sip', rs.has_sip, 'agent_present', rs.has_agent,
             'span_id', substr(encode(sha256(('room:' || rs.room_sid)::bytea), 'hex'), 1, 16)))
    FROM room_sessions rs
    JOIN projects p ON p.id = rs.project_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS total, count(DISTINCT ps.identity)::int AS uniq,
             count(*) FILTER (WHERE ps.left_reason = 'aborted')::int AS aborted
      FROM participant_sessions ps WHERE ps.room_session_id = rs.id
    ) c ON true
    WHERE rs.ended_at IS NOT NULL AND rs.ended_at > greatest($1::timestamptz - ${LOOKBACK}, ${OLDEST})
    ON CONFLICT DO NOTHING`,
  egress: `
    INSERT INTO wide_events (id, project_id, type, ts_start, ts_end, duration_ms, room_name, status, attrs)
    SELECT md5('egress.job:' || e.egress_id)::uuid, e.project_id, 'egress.job', coalesce(e.started_at, e.ended_at), e.ended_at,
           (extract(epoch FROM e.ended_at - coalesce(e.started_at, e.ended_at)) * 1000)::bigint,
           e.room_name, e.status,
           jsonb_strip_nulls(jsonb_build_object('egress_id', e.egress_id, 'egress_type', e.type,
             'error', e.error, 'started_by', e.started_by_sub, 'recording', e.request ? 'storageTargetId'))
    FROM egress_jobs e
    WHERE e.ended_at IS NOT NULL AND e.ended_at > greatest($1::timestamptz - ${LOOKBACK}, ${OLDEST})
    ON CONFLICT DO NOTHING`,
  sip: `
    INSERT INTO wide_events (id, project_id, type, ts_start, ts_end, duration_ms, room_name, identity, kind, status, attrs)
    SELECT md5('sip.call:' || s.id)::uuid, s.project_id, 'sip.call', s.started_at, s.ended_at,
           (extract(epoch FROM s.ended_at - s.started_at) * 1000)::bigint, s.room_name, s.participant_identity,
           'sip', s.end_reason,
           jsonb_strip_nulls(jsonb_build_object('sip_call_id', s.sip_call_id, 'sip_direction', s.direction,
             'sip_trunk_id', s.trunk_id, 'sip_from', ${maskSql('s.from_number')}, 'sip_to', ${maskSql('s.to_number')},
             'end_reason', s.end_reason))
    FROM sip_calls s
    WHERE s.ended_at IS NOT NULL AND s.ended_at > greatest($1::timestamptz - ${LOOKBACK}, ${OLDEST})
    ON CONFLICT DO NOTHING`,
};

/** Job `wide-events` (every minute): idempotent, resumes from `job_cursors`. */
export async function buildWideEvents(pool: pg.Pool, log: Logger): Promise<Record<string, number>> {
  const runAt = new Date();
  const { rows } = await pool.query<{ cursor_ts: Date }>(
    `SELECT cursor_ts FROM job_cursors WHERE name = 'wide-events'`,
  );
  const cursor = rows[0]?.cursor_ts ?? new Date(0);
  const out: Record<string, number> = {};
  for (const [name, q] of Object.entries(SOURCES)) {
    const res = await pool.query(q, [cursor]);
    out[name] = res.rowCount ?? 0;
  }
  await pool.query(
    `INSERT INTO job_cursors (name, cursor_ts) VALUES ('wide-events', $1)
     ON CONFLICT (name) DO UPDATE SET cursor_ts = EXCLUDED.cursor_ts, updated_at = now()`,
    [runAt],
  );
  if (Object.values(out).some(Boolean)) log.info(out, 'wide-events');
  return out;
}

/** Per-project retention (`settings.retention.wideEventsDays`); the 13-month partition drop still applies. */
export async function wideEventRetention(pool: pg.Pool): Promise<number> {
  const res = await pool.query(`
    DELETE FROM wide_events w USING project_settings s
    WHERE w.project_id = s.project_id
      AND (s.settings->'retention'->>'wideEventsDays') IS NOT NULL
      AND w.ts_end < now() - make_interval(days => (s.settings->'retention'->>'wideEventsDays')::int)`);
  return res.rowCount ?? 0;
}

// ───────────── console.request / console.job (doc/12 §4.4) ─────────────

export type ConsoleEvent = {
  type: 'console.request' | 'console.job';
  projectId: string | null;
  start: Date;
  end: Date;
  status: string;
  traceId?: string | null;
  attrs: Record<string, unknown>;
};

/**
 * Batches console events and writes them off the request path. A failed flush is logged and
 * dropped: request logging must never break or slow the API.
 */
export class ConsoleEventWriter {
  private buf: ConsoleEvent[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly pool: Pick<pg.Pool, 'query'>,
    private readonly log: Logger,
    private readonly flushMs = 2000,
    private readonly max = 500,
  ) {}

  push(e: ConsoleEvent) {
    if (this.buf.length >= this.max * 4) return; // back-pressure: drop rather than grow
    this.buf.push(e);
    if (this.buf.length >= this.max) void this.flush();
    else if (!this.timer) this.timer = setTimeout(() => void this.flush(), this.flushMs);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.buf.splice(0, this.max);
    if (!batch.length) return;
    try {
      await this.pool.query(
        `INSERT INTO wide_events (project_id, type, ts_start, ts_end, duration_ms, status, trace_id, attrs)
         SELECT * FROM unnest($1::uuid[], $2::text[], $3::timestamptz[], $4::timestamptz[], $5::bigint[],
                              $6::text[], $7::text[], $8::jsonb[])`,
        [
          batch.map((e) => e.projectId),
          batch.map((e) => e.type),
          batch.map((e) => e.start),
          batch.map((e) => e.end),
          batch.map((e) => Math.round(e.end.getTime() - e.start.getTime())),
          batch.map((e) => e.status),
          batch.map((e) => e.traceId ?? null),
          batch.map((e) => JSON.stringify(e.attrs)),
        ],
      );
    } catch (err) {
      this.log.warn({ err, dropped: batch.length }, 'console events: write failed');
    }
  }
}
