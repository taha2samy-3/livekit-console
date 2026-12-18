import { sql } from 'drizzle-orm';
import type {
  ExportFormat,
  ParticipantKind,
  SessionDetailDto,
  SessionDto,
  SessionParticipantDto,
  SessionsQuery,
  TimelineEventDto,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

type SessionRow = {
  id: string;
  room_name: string;
  started_at: Date;
  ended_at: Date | null;
  ended_reason: string | null;
  peak_participants: number;
  has_recording: boolean;
  has_sip: boolean;
  has_agent: boolean;
  aborted: string | number;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cursor = started_at|id of the last row; keyset pagination, newest first. */
function decodeCursor(c: string): { at: string; id: string } {
  const [at, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!at || !id || Number.isNaN(Date.parse(at)) || !UUID.test(id)) {
    throw new ServiceError('validation', 'Invalid cursor');
  }
  return { at, id };
}
const encodeCursor = (r: SessionRow) =>
  Buffer.from(`${new Date(r.started_at).toISOString()}|${r.id}`).toString('base64url');

/** CSV cell: quoted, and formula-leading characters neutralised (CSV injection). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

/** Session history and the unified timeline (P1-13). Reads go through RLS-scoped transactions. */
export class SessionService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private dto(p: ProjectContext, r: SessionRow): SessionDto {
    const end = r.ended_at ? new Date(r.ended_at).getTime() : null;
    return {
      id: r.id,
      room: fromLiveKitRoom(p, r.room_name) ?? r.room_name,
      startedAt: iso(r.started_at)!,
      endedAt: iso(r.ended_at),
      endedReason: r.ended_reason,
      durationSeconds:
        end === null ? null : Math.round((end - new Date(r.started_at).getTime()) / 1000),
      peakParticipants: r.peak_participants,
      hasRecording: r.has_recording,
      hasSip: r.has_sip,
      hasAgent: r.has_agent,
      aborted: Number(r.aborted),
    };
  }

  async list(
    actor: Actor,
    p: ProjectContext,
    q: SessionsQuery,
  ): Promise<{ items: SessionDto[]; nextCursor: string | null }> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'session.list');
    const cur = q.cursor ? decodeCursor(q.cursor) : null;
    const conds = [sql`s.project_id = ${p.id}`];
    if (q.from) conds.push(sql`s.started_at >= ${q.from}::timestamptz`);
    if (q.to) conds.push(sql`s.started_at < ${q.to}::timestamptz`);
    if (q.room) conds.push(sql`s.room_name = ${toLiveKitRoom(p, q.room)}`);
    if (q.has === 'recording') conds.push(sql`s.has_recording`);
    if (q.has === 'sip') conds.push(sql`s.has_sip`);
    if (q.has === 'agent') conds.push(sql`s.has_agent`);
    if (q.identity) {
      conds.push(sql`EXISTS (SELECT 1 FROM participant_sessions ps
        WHERE ps.room_session_id = s.id AND ps.project_id = s.project_id AND ps.identity = ${q.identity})`);
    }
    if (cur) conds.push(sql`(s.started_at, s.id) < (${cur.at}::timestamptz, ${cur.id}::uuid)`);
    const where = sql.join(conds, sql` AND `);
    const rows = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<SessionRow>(sql`
        SELECT s.id, s.room_name, s.started_at, s.ended_at, s.ended_reason, s.peak_participants,
               s.has_recording, s.has_sip, s.has_agent,
               (SELECT count(*) FROM participant_sessions ps
                 WHERE ps.room_session_id = s.id AND ps.project_id = s.project_id
                   AND ps.left_reason = 'aborted') AS aborted
        FROM room_sessions s WHERE ${where}
        ORDER BY s.started_at DESC, s.id DESC LIMIT ${q.limit + 1}`),
    );
    const page = rows.rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.dto(p, r)),
      nextCursor: rows.rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  }

  async get(actor: Actor, p: ProjectContext, id: string): Promise<SessionDetailDto> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'session.get', {
      type: 'session',
      id,
    });
    if (!UUID.test(id)) throw notFound('Session');
    const { session, parts, tracks } = await scoped(this.db, this.scope(actor, p), async (tx) => {
      const s = await tx.execute<SessionRow>(sql`
        SELECT s.id, s.room_name, s.started_at, s.ended_at, s.ended_reason, s.peak_participants,
               s.has_recording, s.has_sip, s.has_agent,
               (SELECT count(*) FROM participant_sessions ps
                 WHERE ps.room_session_id = s.id AND ps.project_id = s.project_id
                   AND ps.left_reason = 'aborted') AS aborted
        FROM room_sessions s WHERE s.id = ${id}::uuid AND s.project_id = ${p.id}`);
      const pr = await tx.execute<{
        id: string;
        identity: string;
        name: string | null;
        kind: string;
        joined_at: Date;
        left_at: Date | null;
        left_reason: string | null;
      }>(sql`
        SELECT id, identity, name, kind, joined_at, left_at, left_reason
        FROM participant_sessions
        WHERE room_session_id = ${id}::uuid AND project_id = ${p.id}
        ORDER BY joined_at, id LIMIT 1000`);
      const tr = await tx.execute<{
        participant_session_id: string | null;
        source: string | null;
        event: string;
        at: Date;
      }>(sql`
        SELECT participant_session_id, source, event, at FROM track_events
        WHERE room_session_id = ${id}::uuid AND project_id = ${p.id}
        ORDER BY at, id LIMIT 5000`);
      return { session: s.rows[0], parts: pr.rows, tracks: tr.rows };
    });
    if (!session) throw notFound('Session');

    const participants: SessionParticipantDto[] = parts.map((r) => ({
      id: r.id,
      identity: r.identity,
      name: r.name,
      kind: r.kind as ParticipantKind,
      joinedAt: iso(r.joined_at)!,
      leftAt: iso(r.left_at),
      leftReason: r.left_reason,
    }));
    const byId = new Map(participants.map((x) => [x.id, x]));
    const dto = this.dto(p, session);
    const timeline: TimelineEventDto[] = [{ at: dto.startedAt, type: 'room.started' }];
    for (const x of participants) {
      const who = { identity: x.identity, name: x.name, kind: x.kind };
      timeline.push({ at: x.joinedAt, type: 'participant.joined', ...who });
      if (x.leftAt) {
        timeline.push({
          at: x.leftAt,
          type: x.leftReason === 'aborted' ? 'participant.aborted' : 'participant.left',
          ...who,
          detail: x.leftReason,
        });
      }
    }
    for (const t of tracks) {
      const x = t.participant_session_id ? byId.get(t.participant_session_id) : undefined;
      timeline.push({
        at: iso(t.at)!,
        type: t.event === 'published' ? 'track.published' : 'track.unpublished',
        ...(x ? { identity: x.identity, name: x.name, kind: x.kind } : {}),
        trackSource: t.source,
      });
    }
    if (dto.endedAt) timeline.push({ at: dto.endedAt, type: 'room.finished' });
    timeline.sort((a, b) => a.at.localeCompare(b.at));
    return { ...dto, participants, timeline };
  }

  /** Export is a bulk read of history, so it is audited (doc/13). */
  async export(
    actor: Actor,
    p: ProjectContext,
    id: string,
    format: ExportFormat,
  ): Promise<{ contentType: string; filename: string; body: string }> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'session.export', {
      type: 'session',
      id,
    });
    const detail = await this.get(actor, p, id);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'session.export',
        target: { type: 'session', id },
        details: { format },
      },
      async () => {
        if (format === 'json') {
          return {
            contentType: 'application/json',
            filename: `session-${id}.json`,
            body: JSON.stringify(detail, null, 2),
          };
        }
        const head = ['time', 'event', 'identity', 'name', 'kind', 'source', 'detail'];
        const lines = detail.timeline.map((e) =>
          [e.at, e.type, e.identity, e.name, e.kind, e.trackSource, e.detail]
            .map(csvCell)
            .join(','),
        );
        return {
          contentType: 'text/csv; charset=utf-8',
          filename: `session-${id}.csv`,
          body: [head.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n',
        };
      },
    );
  }
}
