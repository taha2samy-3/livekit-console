import { sql } from 'drizzle-orm';
import type { OverviewDto, SeriesDto, SeriesRange } from '@lkc/shared';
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
    const [live, nodes, flags, recent] = await Promise.all([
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
