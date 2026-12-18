import type pg from 'pg';
import type { Logger } from 'pino';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { ProjectRegistry } from '../services/projects.js';
import { resolveProjectForRoom } from '../services/roomScope.js';

/**
 * reconcile-rooms (doc/01 §2.3): webhooks are not guaranteed, so every minute compare the open
 * room_sessions with LiveKit's ListRooms. Sessions whose room is gone are closed as `reconciled`;
 * live rooms we never heard about get a session. A connection that cannot be reached is skipped
 * (never close sessions because LiveKit is down).
 */
export async function reconcileRooms(deps: {
  pool: pg.Pool;
  registry: ProjectRegistry;
  livekit: LiveKitAdapter;
  log: Logger;
}): Promise<{ closed: number; opened: number }> {
  const { pool, registry, livekit, log } = deps;
  let closed = 0;
  let opened = 0;
  const projects = await registry.all();
  const connections = new Map(projects.map((p) => [p.connection.id, p.connection]));

  for (const conn of connections.values()) {
    let live;
    try {
      live = await livekit.call(() => livekit.rooms(conn).listRooms());
    } catch (err) {
      log.warn({ err, connection: conn.name }, 'reconcile: LiveKit unreachable, skipping');
      await pool.query(`UPDATE connections SET status = 'unreachable' WHERE id = $1`, [conn.id]);
      continue;
    }
    const liveSids = new Set(live.map((r) => r.sid));
    const { rows: open } = await pool.query<{ id: string; room_sid: string }>(
      'SELECT id, room_sid FROM room_sessions WHERE connection_id = $1 AND ended_at IS NULL',
      [conn.id],
    );
    for (const s of open) {
      if (liveSids.has(s.room_sid)) continue;
      await pool.query(
        `WITH r AS (UPDATE room_sessions SET ended_at = now(), ended_reason = 'reconciled' WHERE id = $1 RETURNING id)
         UPDATE participant_sessions SET left_at = now(), left_reason = 'reconciled'
         WHERE room_session_id IN (SELECT id FROM r) AND left_at IS NULL`,
        [s.id],
      );
      closed++;
    }
    const known = new Set(open.map((s) => s.room_sid));
    const onConn = projects.filter((p) => p.connectionId === conn.id);
    for (const r of live) {
      if (known.has(r.sid)) continue;
      const project = resolveProjectForRoom(onConn, r.name);
      if (!project) continue;
      const started =
        Number(r.creationTime) > 0 ? new Date(Number(r.creationTime) * 1000) : new Date();
      const res = await pool.query(
        `INSERT INTO room_sessions (project_id, connection_id, room_sid, room_name, started_at, peak_participants)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (room_sid) DO NOTHING`,
        [project.id, conn.id, r.sid, r.name, started, r.numParticipants],
      );
      opened += res.rowCount ?? 0;
    }
    if (conn.status !== 'ok')
      await pool.query(`UPDATE connections SET status = 'ok' WHERE id = $1`, [conn.id]);
  }
  if (closed || opened) log.info({ closed, opened }, 'reconcile-rooms');
  return { closed, opened };
}

/** retention (doc/08 §5): drop whole monthly partitions, purge small tables, pre-create partitions. */
export async function runRetention(pool: pg.Pool, log: Logger) {
  const month = (n: number) => `now() - interval '${n} months'`;
  await pool.query('SELECT console_ensure_partitions(3)');
  const dropped: Record<string, number> = {};
  for (const [table, cutoff] of [
    ['webhook_events', `now() - interval '30 days'`],
    ['participant_sessions', month(13)],
    ['track_events', month(13)],
    ['audit_log', month(24)],
    ['wide_events', month(13)], // doc/12 §4.5 default
  ] as const) {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT console_drop_partitions_before($1, ${cutoff}) AS n`,
      [table],
    );
    dropped[table] = rows[0]?.n ?? 0;
  }
  await pool.query(`DELETE FROM webhook_event_keys WHERE received_at < now() - interval '30 days'`);
  await pool.query(`DELETE FROM room_sessions WHERE started_at < ${month(13)}`);
  log.info({ dropped }, 'retention');
  return dropped;
}
