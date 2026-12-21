import { sql } from 'drizzle-orm';
import type { OverviewDto, OverviewMetrics24h, SeriesDto, SeriesRange } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import { instantQuery } from '../prometheus/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission } from './authz.js';
import type { ProjectContext } from './projects.js';
import type { RoomService } from './rooms.js';
import { fromLiveKitRoom } from './roomScope.js';

const RECENT_EVENTS = [
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
  'egress_started',
  'egress_ended',
];

/** [window, bucket] per range; every chart is 60 points. */
const RANGES: Record<SeriesRange, { windowSec: number; stepSec: number }> = {
  '1h': { windowSec: 3600, stepSec: 60 },
  '24h': { windowSec: 86400, stepSec: 1440 },
  '7d': { windowSec: 7 * 86400, stepSec: 10080 },
  '30d': { windowSec: 30 * 86400, stepSec: 43200 },
};

const SIP_FAILED_SQL = `(end_reason = 'aborted' OR end_reason ~* '(fail|error|busy|reject|unavailable|timeout)')`;

/** Overview (P1-15). Project numbers come from the project's own data; Prometheus is cluster health only. */
export class OverviewService {
  constructor(
    private readonly db: Db,
    private readonly rooms: RoomService,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async get(actor: Actor, p: ProjectContext): Promise<OverviewDto> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'overview.get');
    const [live, nodes, flags, recent, metrics24h] = await Promise.all([
      this.rooms.list(actor, p).then(
        (r) => ({ ok: true as const, rooms: r }),
        () => ({ ok: false as const, rooms: [] }),
      ),
      // Cluster-wide, so it says nothing about this project: only platform admins get it (IMP-016).
      actor.permissions.has('platform:admin')
        ? instantQuery(p.connection.prometheusUrl ?? null, 'nodes')
        : Promise.resolve(null),
      scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<{ sip: string; agent: string }>(sql`
          SELECT count(*) FILTER (WHERE has_sip) AS sip, count(*) FILTER (WHERE has_agent) AS agent
          FROM room_sessions WHERE project_id = ${p.id} AND ended_at IS NULL`),
      ),
      scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<{
          received_at: Date;
          event: string;
          room_name: string | null;
          identity: string | null;
        }>(sql`
          SELECT received_at, event, room_name, payload->'participant'->>'identity' AS identity
          FROM webhook_events
          WHERE project_id = ${p.id} AND event IN (${sql.join(
            RECENT_EVENTS.map((e) => sql`${e}`),
            sql`, `,
          )})
            AND received_at > now() - interval '7 days'
          ORDER BY id DESC LIMIT 10`),
      ),
      this.loadMetrics24h(actor, p),
    ]);
    const f = flags.rows[0];
    return {
      kpis: {
        liveRooms: live.rooms.length,
        participants: live.rooms.reduce((n, r) => n + r.numParticipants, 0),
        recording: live.rooms.filter((r) => r.activeRecording).length,
        roomsWithSip: Number(f?.sip ?? 0),
        roomsWithAgent: Number(f?.agent ?? 0),
      },
      health: {
        livekit: live.ok ? 'ok' : 'down',
        nodes,
        lastWebhookAt: p.connection.lastWebhookAt?.toISOString() ?? null,
      },
      recent: recent.rows.map((r) => ({
        at: new Date(r.received_at).toISOString(),
        event: r.event,
        room: r.room_name ? (fromLiveKitRoom(p, r.room_name) ?? r.room_name) : null,
        identity: r.identity,
      })),
      metrics24h,
    };
  }

  /** Project-scoped 24h analytics from existing history tables (no Prometheus, no schema change). */
  private async loadMetrics24h(actor: Actor, p: ProjectContext): Promise<OverviewMetrics24h> {
    const sc = this.scope(actor, p);
    const [ps, roomsDur, mix, reasons, egress, sip] = await Promise.all([
      scoped(this.db, sc, (tx) =>
        tx.execute<{ total: string; aborted: string; minutes: string }>(sql`
          SELECT count(*) AS total,
                 count(*) FILTER (WHERE left_reason = 'aborted') AS aborted,
                 coalesce(sum(greatest(0, extract(epoch FROM coalesce(left_at, now()) - joined_at))) / 60.0, 0) AS minutes
          FROM participant_sessions
          WHERE project_id = ${p.id} AND joined_at > now() - interval '24 hours'`),
      ),
      scoped(this.db, sc, (tx) =>
        tx.execute<{ p50: string | null; p95: string | null }>(sql`
          SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at)) AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at)) AS p95
          FROM room_sessions
          WHERE project_id = ${p.id} AND ended_at IS NOT NULL AND started_at > now() - interval '24 hours'`),
      ),
      scoped(this.db, sc, (tx) =>
        tx.execute<{ kind: string; n: string }>(sql`
          SELECT kind, count(*) AS n
          FROM participant_sessions
          WHERE project_id = ${p.id} AND joined_at > now() - interval '24 hours'
          GROUP BY kind`),
      ),
      scoped(this.db, sc, (tx) =>
        tx.execute<{ reason: string; n: string }>(sql`
          SELECT coalesce(nullif(disconnect_reason, ''), left_reason) AS reason, count(*) AS n
          FROM participant_sessions
          WHERE project_id = ${p.id} AND left_at IS NOT NULL AND joined_at > now() - interval '24 hours'
          GROUP BY 1 ORDER BY 2 DESC LIMIT 5`),
      ),
      scoped(this.db, sc, (tx) =>
        tx.execute<{ ok: string; failed: string }>(sql`
          SELECT count(*) FILTER (WHERE status = 'EGRESS_COMPLETE') AS ok,
                 count(*) FILTER (WHERE status IN ('EGRESS_FAILED', 'EGRESS_ABORTED')) AS failed
          FROM egress_jobs
          WHERE project_id = ${p.id} AND coalesce(ended_at, updated_at) > now() - interval '24 hours'`),
      ),
      scoped(this.db, sc, (tx) =>
        tx.execute<{ total: string; failed: string }>(sql`
          SELECT count(*) AS total,
                 count(*) FILTER (WHERE ${sql.raw(SIP_FAILED_SQL)}) AS failed
          FROM sip_calls
          WHERE project_id = ${p.id} AND ended_at > now() - interval '24 hours'`),
      ),
    ]);

    const connectionsTotal = Number(ps.rows[0]?.total ?? 0);
    const connectionsAborted = Number(ps.rows[0]?.aborted ?? 0);
    const participantMix: OverviewMetrics24h['participantMix'] = {
      standard: 0,
      agent: 0,
      sip: 0,
      ingress: 0,
      egress: 0,
    };
    for (const row of mix.rows) {
      if (row.kind in participantMix) {
        participantMix[row.kind as keyof typeof participantMix] = Number(row.n);
      }
    }

    return {
      connectionsTotal,
      connectionsAborted,
      abortRate:
        connectionsTotal > 0 ? Math.round((connectionsAborted / connectionsTotal) * 1000) / 10 : 0,
      connectionMinutes: Math.round(Number(ps.rows[0]?.minutes ?? 0)),
      medianDurationSec:
        roomsDur.rows[0]?.p50 != null ? Math.round(Number(roomsDur.rows[0].p50)) : null,
      p95DurationSec:
        roomsDur.rows[0]?.p95 != null ? Math.round(Number(roomsDur.rows[0].p95)) : null,
      egressSucceeded: Number(egress.rows[0]?.ok ?? 0),
      egressFailed: Number(egress.rows[0]?.failed ?? 0),
      sipCallsTotal: Number(sip.rows[0]?.total ?? 0),
      sipCallsFailed: Number(sip.rows[0]?.failed ?? 0),
      participantMix,
      disconnectReasons: reasons.rows
        .filter((r) => !!r.reason)
        .map((r) => ({ reason: r.reason, count: Number(r.n) })),
    };
  }

  /** Concurrent participants over time, sampled from this project's participant sessions. */
  async series(actor: Actor, p: ProjectContext, range: SeriesRange): Promise<SeriesDto> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'overview.series');
    const { windowSec, stepSec } = RANGES[range];
    const rows = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ t: Date; n: string }>(sql`
        WITH b AS (
          SELECT generate_series(now() - make_interval(secs => ${windowSec}),
                                 now(), make_interval(secs => ${stepSec})) AS t)
        SELECT b.t, count(ps.id) AS n
        FROM b LEFT JOIN participant_sessions ps
          ON ps.project_id = ${p.id}
         AND ps.joined_at > now() - make_interval(secs => ${windowSec}) - interval '1 day'
         AND ps.joined_at <= b.t AND coalesce(ps.left_at, 'infinity'::timestamptz) > b.t
        GROUP BY b.t ORDER BY b.t`),
    );
    return {
      range,
      points: rows.rows.map((r) => ({
        at: new Date(r.t).toISOString(),
        participants: Number(r.n),
      })),
    };
  }
}
