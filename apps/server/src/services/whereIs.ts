import { sql } from 'drizzle-orm';
import type { WhereIsLive, WhereIsResult, WhereIsToday } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission } from './authz.js';
import type { ProjectContext } from './projects.js';
import type { RoomService } from './rooms.js';
import { fromLiveKitRoom } from './roomScope.js';

/** Live participants are searched in at most this many rooms, so one query cannot fan out unbounded. */
const MAX_ROOMS = 50;
const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** "Where is…" (D8, P1-14): live from ListParticipants, today's history from participant_sessions. */
export class WhereIsService {
  constructor(
    private readonly db: Db,
    private readonly rooms: RoomService,
    private readonly audit: AuditWriter,
  ) {}

  async search(actor: Actor, p: ProjectContext, q: string): Promise<WhereIsResult> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'whereis.search');
    const needle = q.toLowerCase();
    const all = await this.rooms.list(actor, p);
    const scanned = all.slice(0, MAX_ROOMS);
    const live: WhereIsLive[] = [];
    await Promise.all(
      scanned.map(async (r) => {
        const people = await this.rooms.listParticipants(actor, p, r.name);
        for (const x of people) {
          const hay = [x.identity, x.name, ...Object.values(x.attributes)].join('\n').toLowerCase();
          if (!hay.includes(needle)) continue;
          const mic = x.tracks.find((t) => t.source === 'microphone');
          live.push({
            room: r.name,
            identity: x.identity,
            name: x.name,
            kind: x.kind,
            joinedAt: x.joinedAt,
            micMuted: mic ? mic.muted : null,
            cameraOn: x.tracks.some((t) => t.source === 'camera' && !t.muted),
          });
        }
      }),
    );
    live.sort((a, b) => (b.joinedAt ?? '').localeCompare(a.joinedAt ?? ''));

    const scope = { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
    const pattern = like(q);
    const rows = await scoped(this.db, scope, (tx) =>
      tx.execute<{
        id: string;
        room_name: string;
        identity: string;
        name: string | null;
        joined_at: Date;
        left_at: Date | null;
      }>(sql`
        SELECT s.id, s.room_name, ps.identity, ps.name, ps.joined_at, ps.left_at
        FROM participant_sessions ps
        JOIN room_sessions s ON s.id = ps.room_session_id AND s.project_id = ps.project_id
        WHERE ps.project_id = ${p.id}
          AND ps.joined_at >= now() - interval '24 hours'
          AND (ps.identity ILIKE ${pattern} OR ps.name ILIKE ${pattern}
               OR ps.sip_from ILIKE ${pattern} OR ps.sip_to ILIKE ${pattern} OR ps.kc_sub = ${q})
        ORDER BY ps.joined_at DESC LIMIT 50`),
    );
    const today: WhereIsToday[] = rows.rows.map((r) => ({
      sessionId: r.id,
      room: fromLiveKitRoom(p, r.room_name) ?? r.room_name,
      identity: r.identity,
      name: r.name,
      joinedAt: new Date(r.joined_at).toISOString(),
      leftAt: r.left_at ? new Date(r.left_at).toISOString() : null,
    }));
    return { live, today, truncated: all.length > MAX_ROOMS };
  }
}
