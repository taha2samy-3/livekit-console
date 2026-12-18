import {
  DisconnectReason,
  EgressStatus,
  IngressState_Status,
  ParticipantInfo_Kind,
  type EgressInfo,
  type ParticipantInfo,
} from '@livekit/protocol';
import type { WebhookEvent } from 'livekit-server-sdk';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import { participantKind, trackDto } from '../livekit/dto.js';
import type { ProjectContext, ProjectRegistry } from '../services/projects.js';
import { fromLiveKitRoom, resolveProjectForRoom } from '../services/roomScope.js';
import { EventBus, type LiveEvent } from './bus.js';

/** doc/08 §5 default when the project has no `retention.recordingsDays`. */
export const DEFAULT_RECORDING_DAYS = 90;

export type WebhookResult =
  | { status: 'stored'; eventId: string; projectId: string | null }
  | { status: 'duplicate'; eventId: string }
  | { status: 'unknown-connection' }
  | { status: 'invalid-signature' };

/** LiveKit webhook name → SSE event type (doc/09 §3). */
export const LIVE_EVENT_TYPE: Record<string, string> = {
  room_started: 'room.started',
  room_finished: 'room.finished',
  participant_joined: 'participant.joined',
  participant_left: 'participant.left',
  participant_connection_aborted: 'participant.left',
  track_published: 'track.published',
  track_unpublished: 'track.unpublished',
  egress_started: 'egress.updated',
  egress_updated: 'egress.updated',
  egress_ended: 'egress.updated',
  ingress_started: 'ingress.updated',
  ingress_ended: 'ingress.updated',
};

function eventTime(e: WebhookEvent): Date {
  const s = Number(e.createdAt ?? 0n);
  return s > 0 ? new Date(s * 1000) : new Date();
}

export function leftReason(e: WebhookEvent): 'left' | 'aborted' | 'removed' {
  if (e.event === 'participant_connection_aborted') return 'aborted';
  const r = e.participant?.disconnectReason;
  return r === DisconnectReason.PARTICIPANT_REMOVED || r === DisconnectReason.ROOM_DELETED
    ? 'removed'
    : 'left';
}

/** Short DTO for browsers: never the room prefix (R6), never the full payload. */
export function liveEventData(e: WebhookEvent, project: ProjectContext): Record<string, unknown> {
  const room = e.room?.name ?? e.egressInfo?.roomName ?? e.ingressInfo?.roomName;
  return {
    ...(room ? { room: fromLiveKitRoom(project, room) } : {}),
    ...(e.room ? { numParticipants: e.room.numParticipants } : {}),
    ...(e.participant
      ? {
          participant: {
            identity: e.participant.identity,
            name: e.participant.name,
            kind: participantKind(e.participant.kind),
          },
        }
      : {}),
    ...(e.event.startsWith('participant_') && e.event !== 'participant_joined'
      ? { reason: leftReason(e) }
      : {}),
    ...(e.track
      ? {
          track: {
            sid: e.track.sid,
            source: trackDto(e.track).source,
            type: trackDto(e.track).type,
          },
        }
      : {}),
    ...(e.egressInfo ? { egress: { id: e.egressInfo.egressId, status: e.egressInfo.status } } : {}),
  };
}

/**
 * Event Pipeline (doc/01 §3.3, P1-09): verify → dedupe → store → map to project → history → SSE.
 * Runs on the system pool (BYPASSRLS): webhooks are not user requests. History processing errors
 * are stored on the event row and never fail the webhook (LiveKit would retry forever).
 */
export class WebhookPipeline {
  constructor(
    private readonly pool: pg.Pool,
    private readonly registry: ProjectRegistry,
    private readonly livekit: LiveKitAdapter,
    private readonly log: Logger,
    /** Called after a `room_started` is committed (auto-recording, P2-16). Errors are logged. */
    private readonly onRoomStarted?: (project: ProjectContext, fullRoom: string) => Promise<void>,
    /** Called after any stored event for a known project (automations, P3-04). Errors are logged. */
    private readonly onEvent?: (project: ProjectContext, event: WebhookEvent) => Promise<void>,
  ) {}

  async receive(
    connectionId: string,
    body: string,
    authHeader: string | undefined,
  ): Promise<WebhookResult> {
    const conn = await this.registry.connection(connectionId).catch(() => undefined);
    if (!conn) return { status: 'unknown-connection' };

    let event: WebhookEvent;
    try {
      event = await this.livekit.webhookReceiver(conn).receive(body, authHeader);
    } catch (err) {
      this.log.warn({ err, connectionId }, 'webhook signature verification failed');
      return { status: 'invalid-signature' };
    }
    return this.ingest(conn.id, event, JSON.parse(body) as Record<string, unknown>);
  }

  /** Store + process an already-verified event. Also used by "send test event" (Phase 2). */
  async ingest(
    connectionId: string,
    event: WebhookEvent,
    payload: Record<string, unknown>,
  ): Promise<WebhookResult> {
    const roomName =
      event.room?.name ?? event.egressInfo?.roomName ?? event.ingressInfo?.roomName ?? null;
    const projects = await this.registry.onConnection(connectionId);
    const project = roomName ? resolveProjectForRoom(projects, roomName) : undefined;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const fresh = await client.query(
        'INSERT INTO webhook_event_keys (connection_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1',
        [connectionId, event.id],
      );
      if (fresh.rowCount === 0) {
        await client.query('ROLLBACK');
        return { status: 'duplicate', eventId: event.id };
      }
      const at = eventTime(event);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO webhook_events (connection_id, event_id, event, room_name, project_id, payload, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
        [connectionId, event.id, event.event, roomName, project?.id ?? null, payload],
      );
      const rowId = rows[0]!.id;
      await client.query(
        'UPDATE connections SET last_webhook_at = now(), status = $2 WHERE id = $1',
        [connectionId, 'ok'],
      );

      let error: string | null = null;
      if (project) {
        await client.query('SAVEPOINT history');
        try {
          await this.applyHistory(client, connectionId, project, event, at);
          await client.query('RELEASE SAVEPOINT history');
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT history');
          error = (err as Error).message;
          this.log.error(
            { err, event: event.event, eventId: event.id },
            'webhook history processing failed',
          );
        }
      }
      await client.query(
        'UPDATE webhook_events SET processed_at = now(), error = $2 WHERE id = $1',
        [rowId, error],
      );

      const type = LIVE_EVENT_TYPE[event.event];
      if (project && type) {
        const live: LiveEvent = {
          id: rowId,
          projectId: project.id,
          type,
          at: at.toISOString(),
          data: liveEventData(event, project),
        };
        await EventBus.publish(client, live); // NOTIFY is delivered on COMMIT
      }
      await client.query('COMMIT');
      if (project && event.event === 'room_started' && event.room?.name && this.onRoomStarted)
        void this.onRoomStarted(project, event.room.name).catch((err) =>
          this.log.error({ err, room: event.room?.name }, 'room_started hook failed'),
        );
      if (project && this.onEvent)
        void this.onEvent(project, event).catch((err) =>
          this.log.error({ err, event: event.event }, 'event hook failed'),
        );
      return { status: 'stored', eventId: event.id, projectId: project?.id ?? null };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** room/participant/track history (doc/04 §6). */
  private async applyHistory(
    c: pg.PoolClient,
    connectionId: string,
    project: ProjectContext,
    e: WebhookEvent,
    at: Date,
  ): Promise<void> {
    const room = e.room;
    const ensureRoomSession = async (): Promise<string | null> => {
      if (!room?.sid) return null;
      // Also covers a missed room_started (webhooks are not guaranteed).
      const started =
        Number(room.creationTime ?? 0n) > 0 ? new Date(Number(room.creationTime) * 1000) : at;
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO room_sessions (project_id, connection_id, room_sid, room_name, started_at, metadata)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (room_sid) DO UPDATE SET room_name = EXCLUDED.room_name
         RETURNING id`,
        [
          project.id,
          connectionId,
          room.sid,
          room.name,
          started,
          room.metadata ? { raw: room.metadata } : null,
        ],
      );
      return rows[0]!.id;
    };

    switch (e.event) {
      case 'room_started':
        await ensureRoomSession();
        return;
      case 'room_finished': {
        if (!room?.sid) return;
        const id = await ensureRoomSession();
        await c.query(
          `UPDATE room_sessions SET ended_at = coalesce(ended_at, $2), ended_reason = coalesce(ended_reason, 'finished') WHERE id = $1`,
          [id, at],
        );
        await c.query(
          `UPDATE participant_sessions SET left_at = $2, left_reason = 'reconciled' WHERE room_session_id = $1 AND left_at IS NULL`,
          [id, at],
        );
        return;
      }
      case 'participant_joined': {
        const p = e.participant;
        const roomSessionId = await ensureRoomSession();
        if (!p || !roomSessionId) return;
        const kind = participantKind(p.kind);
        // doc/02 §5.4: identity = Keycloak sub for employees, or `kc_sub` attribute.
        const kcSub = p.attributes?.kc_sub ?? (isUuid(p.identity) ? p.identity : null);
        const joined = Number(p.joinedAt ?? 0n) > 0 ? new Date(Number(p.joinedAt) * 1000) : at;
        await c.query(
          `INSERT INTO participant_sessions
             (project_id, room_session_id, participant_sid, identity, name, kind, kc_sub, joined_at, attributes, sip_from, sip_to)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
           WHERE NOT EXISTS (SELECT 1 FROM participant_sessions WHERE participant_sid = $3)`,
          [
            project.id,
            roomSessionId,
            p.sid,
            p.identity,
            p.name || null,
            kind,
            kcSub,
            joined,
            p.attributes && Object.keys(p.attributes).length ? p.attributes : null,
            p.kind === ParticipantInfo_Kind.SIP
              ? (p.attributes?.['sip.phoneNumber'] ?? null)
              : null,
            p.kind === ParticipantInfo_Kind.SIP
              ? (p.attributes?.['sip.trunkPhoneNumber'] ?? null)
              : null,
          ],
        );
        await c.query(
          `UPDATE room_sessions rs SET
             peak_participants = greatest(rs.peak_participants,
               (SELECT count(*) FROM participant_sessions ps WHERE ps.room_session_id = rs.id AND ps.left_at IS NULL)),
             has_sip = rs.has_sip OR $2, has_agent = rs.has_agent OR $3
           WHERE rs.id = $1`,
          [roomSessionId, kind === 'sip', kind === 'agent'],
        );
        if (kind === 'sip')
          await upsertSipCall(
            c,
            project,
            p,
            joined,
            room?.name ? fromLiveKitRoom(project, room.name) : null,
          );
        return;
      }
      case 'participant_left':
      case 'participant_connection_aborted': {
        const p = e.participant;
        if (!p) return;
        await c.query(
          `UPDATE participant_sessions SET left_at = $2, left_reason = $3 WHERE participant_sid = $1 AND left_at IS NULL`,
          [p.sid, at, leftReason(e)],
        );
        const callId = p.attributes?.['sip.callID'];
        if (p.kind === ParticipantInfo_Kind.SIP && callId)
          await c.query(
            `UPDATE sip_calls SET ended_at = coalesce(ended_at, $2), end_reason = coalesce(end_reason, $3),
               status = 'ended' WHERE sip_call_id = $1`,
            [callId, at, p.attributes?.['sip.callStatus'] || leftReason(e)],
          );
        return;
      }
      case 'ingress_started':
      case 'ingress_ended': {
        const info = e.ingressInfo;
        if (!info?.ingressId) return;
        await c.query(
          `UPDATE ingress_items SET status = $2, status_at = $3 WHERE ingress_id = $1 AND project_id = $4`,
          [
            info.ingressId,
            IngressState_Status[info.state?.status ?? 0] ?? 'ENDPOINT_INACTIVE',
            at,
            project.id,
          ],
        );
        return;
      }
      case 'track_published':
      case 'track_unpublished': {
        if (!e.track || !e.participant) return;
        const roomSessionId = await ensureRoomSession();
        const { rows } = await c.query<{ id: string }>(
          'SELECT id FROM participant_sessions WHERE participant_sid = $1 ORDER BY joined_at DESC LIMIT 1',
          [e.participant.sid],
        );
        await c.query(
          `INSERT INTO track_events (project_id, participant_session_id, room_session_id, track_sid, kind, source, event, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            project.id,
            rows[0]?.id ?? null,
            roomSessionId,
            e.track.sid,
            trackDto(e.track).type,
            trackDto(e.track).source,
            e.event === 'track_published' ? 'published' : 'unpublished',
            at,
          ],
        );
        return;
      }
      case 'egress_started':
      case 'egress_updated':
      case 'egress_ended': {
        const info = e.egressInfo;
        if (!info?.egressId) return;
        const roomName = info.roomName ? fromLiveKitRoom(project, info.roomName) : null;
        const started = epochToDate(info.startedAt);
        const ended = e.event === 'egress_ended' ? (epochToDate(info.endedAt) ?? at) : null;
        // The request is NOT copied from the webhook: it can hold storage credentials (R5).
        // Egress started from the Console already has a sanitized request; others keep '{}'.
        await c.query(
          `INSERT INTO egress_jobs (egress_id, project_id, room_name, type, status, started_at, ended_at, error, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (egress_id) DO UPDATE SET
             status = EXCLUDED.status,
             started_at = coalesce(egress_jobs.started_at, EXCLUDED.started_at),
             ended_at = coalesce(EXCLUDED.ended_at, egress_jobs.ended_at),
             error = coalesce(nullif(EXCLUDED.error, ''), egress_jobs.error),
             updated_at = EXCLUDED.updated_at`,
          [
            info.egressId,
            project.id,
            roomName,
            egressType(info.request.case),
            EgressStatus[info.status] ?? String(info.status),
            started,
            ended,
            info.error || null,
            at,
          ],
        );
        // A finished Console recording becomes a library entry (P2-03). Egress started elsewhere
        // has no storage target on record, so it is not added.
        if (e.event === 'egress_ended' && info.status === EgressStatus.EGRESS_COMPLETE)
          await insertRecordings(c, info, at);
        if (e.event === 'egress_started' && info.roomName) {
          await c.query(
            `UPDATE room_sessions SET has_recording = true WHERE connection_id = $1 AND room_name = $2 AND ended_at IS NULL`,
            [connectionId, info.roomName],
          );
        }
        return;
      }
      default:
        return; // stored raw only
    }
  }
}

/** LiveKit request oneof case → our egress type (doc/08 §2.4). */
export function egressType(c: string | undefined): string {
  switch (c) {
    case 'roomComposite':
      return 'room_composite';
    case 'trackComposite':
      return 'track_composite';
    case 'web':
    case 'participant':
    case 'track':
      return c;
    default:
      return c ?? 'unknown'; // generic 'egress' or 'replay'
  }
}

/** Egress timestamps are int64 epochs; accept s, ms or ns so a unit change cannot corrupt history. */
export function epochToDate(v: bigint | undefined): Date | null {
  const n = Number(v ?? 0n);
  if (n <= 0) return null;
  if (n > 1e17) return new Date(n / 1e6); // ns
  if (n > 1e14) return new Date(n / 1e3); // µs
  if (n > 1e11) return new Date(n); // ms
  return new Date(n * 1000); // s
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

/**
 * A finished Console recording becomes a library entry (P2-03). Egress started elsewhere has no
 * storage target on record, so it is not added. Used by the webhook and by reconcile-egress.
 */
export async function insertRecordings(
  c: Pick<pg.Pool, 'query'>,
  info: EgressInfo,
  at: Date,
): Promise<void> {
  for (const f of info.fileResults) {
    if (!f.filename) continue;
    await c.query(
      `INSERT INTO recordings (project_id, egress_id, storage_target_id, object_key, content_type,
                               duration_ms, size_bytes, expires_at)
       SELECT j.project_id, j.egress_id, (j.request->>'storageTargetId')::uuid, $2, 'video/mp4',
              $3, $4,
              $5::timestamptz + make_interval(days => coalesce(
                (SELECT (s.settings->'retention'->>'recordingsDays')::int FROM project_settings s
                 WHERE s.project_id = j.project_id), $6))
       FROM egress_jobs j
       WHERE j.egress_id = $1 AND j.request ? 'storageTargetId'
       ON CONFLICT (storage_target_id, object_key) DO NOTHING`,
      [
        info.egressId,
        f.filename,
        Number(f.duration ?? 0n) > 0 ? Math.round(Number(f.duration) / 1e6) : null,
        Number(f.size ?? 0n) > 0 ? Number(f.size) : null,
        at,
        DEFAULT_RECORDING_DAYS,
      ],
    );
  }
}

/**
 * A SIP participant is one call (P2-05). LiveKit sets `sip.*` attributes; the direction follows
 * from which kind of trunk the project registered (outbound trunks are only used for dial-out).
 * For inbound calls `phoneNumber` is the caller; for outbound it is the callee.
 */
async function upsertSipCall(
  c: Pick<pg.PoolClient, 'query'>,
  project: ProjectContext,
  p: ParticipantInfo,
  at: Date,
  room: string | null,
): Promise<void> {
  const a = p.attributes ?? {};
  const callId = a['sip.callID'];
  if (!callId) return;
  const trunkId = a['sip.trunkID'] || null;
  const { rows } = await c.query<{ t: string }>(
    `SELECT resource_type AS t FROM sip_ownership WHERE resource_id = $1`,
    [trunkId],
  );
  const outbound = rows[0]?.t === 'outbound_trunk';
  const remote = a['sip.phoneNumber'] || null;
  const local = a['sip.trunkPhoneNumber'] || null;
  await c.query(
    `INSERT INTO sip_calls (project_id, sip_call_id, direction, trunk_id, from_number, to_number, room_name,
                            participant_identity, status, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (sip_call_id) DO UPDATE SET status = EXCLUDED.status`,
    [
      project.id,
      callId,
      outbound ? 'outbound' : 'inbound',
      trunkId,
      outbound ? local : remote,
      outbound ? remote : local,
      room,
      p.identity,
      a['sip.callStatus'] || 'active',
      at,
    ],
  );
}
