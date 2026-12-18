import type pg from 'pg';
import { instruments } from '../telemetry/index.js';
import type { Logger } from 'pino';
import type { KeycloakAdmin } from '../auth/keycloakAdmin.js';
import { deprovisionedUsers } from '../auth/keycloakAdmin.js';
import { systemActor } from '../auth/actor.js';
import type { SessionStore } from '../auth/sessions.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import type { ProjectRegistry } from './projects.js';
import { fromLiveKitRoom, resolveProjectForRoom } from './roomScope.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_KEY = 'deprovision.admin_events_cursor';
/** At most this many Keycloak lookups per reconcile run. */
const MAX_LOOKUPS = 200;

export type DeprovisionDeps = {
  pool: pg.Pool;
  registry: ProjectRegistry;
  livekit: LiveKitAdapter;
  sessions: SessionStore;
  audit: AuditWriter;
  keycloak: Pick<KeycloakAdmin, 'getUser' | 'userEvents'>;
  log: Logger;
};

type Seen = { sub: string; connectionId: string; room: string; identity: string };

/**
 * Deprovisioning layers 4 and 5 (doc/02 §5): kick a removed or disabled user out of every room
 * (identity = sub, or attribute kc_sub), end their Console sessions, and audit it.
 */
export class Deprovisioner {
  constructor(private readonly d: DeprovisionDeps) {}

  /** Remove `sub` everywhere. Failures on one room never stop the others. */
  async deprovision(sub: string, source: 'event' | 'reconcile') {
    const { registry, livekit, audit, log } = this.d;
    const actor = systemActor('deprovision');
    const sessionsDeleted = await this.d.sessions.deleteBy({ sub });
    const projects = await registry.all();
    const removed: string[] = [];
    let failed = 0;

    for (const conn of new Map(projects.map((p) => [p.connection.id, p.connection])).values()) {
      const onConn = projects.filter((p) => p.connectionId === conn.id);
      let rooms;
      try {
        rooms = await livekit.call(() => livekit.rooms(conn).listRooms());
      } catch (err) {
        log.warn({ err, connection: conn.name }, 'deprovision: LiveKit unreachable');
        failed++;
        continue;
      }
      for (const room of rooms) {
        const people = await livekit
          .call(() => livekit.rooms(conn).listParticipants(room.name))
          .catch(() => []);
        for (const person of people) {
          if (person.identity !== sub && person.attributes?.['kc_sub'] !== sub) continue;
          const project = resolveProjectForRoom(onConn, room.name);
          const short = project ? (fromLiveKitRoom(project, room.name) ?? room.name) : room.name;
          try {
            await livekit.call(() =>
              livekit.rooms(conn).removeParticipant(room.name, person.identity),
            );
            removed.push(short);
            instruments.deprovisionRemoved.add(1, { source });
            await audit.write({
              actor,
              projectId: project?.id ?? null,
              action: 'participant.deprovision',
              targetType: 'user',
              targetId: sub,
              result: 'success',
              details: { source, room: short, identity: person.identity },
            });
          } catch (err) {
            failed++;
            log.error({ err, room: short }, 'deprovision: removeParticipant failed');
            await audit.write({
              actor,
              projectId: project?.id ?? null,
              action: 'participant.deprovision',
              targetType: 'user',
              targetId: sub,
              result: 'error',
              details: { source, room: short },
            });
          }
        }
      }
    }
    if (removed.length === 0 && sessionsDeleted > 0) {
      await audit.write({
        actor,
        projectId: null,
        action: 'user.deprovision',
        targetType: 'user',
        targetId: sub,
        result: 'success',
        details: { source, sessionsDeleted },
      });
    }
    return { removedFrom: removed, sessionsDeleted, failed };
  }

  /** Layer 4: poll Keycloak admin events (once a minute). The first run starts from "now". */
  async pollEvents(now = Date.now()): Promise<string[]> {
    const { pool, keycloak } = this.d;
    const { rows } = await pool.query<{ value: { time: number } }>(
      'SELECT value FROM system_state WHERE key = $1',
      [CURSOR_KEY],
    );
    const since = rows[0]?.value.time ?? now;
    const events = await keycloak.userEvents(since);
    const subs = deprovisionedUsers(events);
    if (events.length > 0)
      this.d.log.info({ events: events.length, users: subs.length }, 'deprovision: admin events');
    for (const sub of subs) await this.deprovision(sub, 'event');
    const next = events.reduce((m, e) => Math.max(m, e.time), since);
    await pool.query(
      `INSERT INTO system_state (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [CURSOR_KEY, JSON.stringify({ time: next })],
    );
    return subs;
  }

  /** Layer 5: every identity that looks like a Keycloak sub is checked against Keycloak. */
  async reconcile(): Promise<string[]> {
    const { registry, livekit, keycloak, log } = this.d;
    const projects = await registry.all();
    const seen = new Map<string, Seen>();
    for (const conn of new Map(projects.map((p) => [p.connection.id, p.connection])).values()) {
      const rooms = await livekit
        .call(() => livekit.rooms(conn).listRooms())
        .catch((err) => {
          log.warn({ err, connection: conn.name }, 'deprovision reconcile: LiveKit unreachable');
          return [];
        });
      for (const room of rooms) {
        const people = await livekit
          .call(() => livekit.rooms(conn).listParticipants(room.name))
          .catch(() => []);
        for (const p of people) {
          for (const sub of [p.identity, p.attributes?.['kc_sub']]) {
            if (sub && UUID.test(sub) && !seen.has(sub)) {
              seen.set(sub, { sub, connectionId: conn.id, room: room.name, identity: p.identity });
            }
          }
        }
      }
    }
    const gone: string[] = [];
    for (const sub of [...seen.keys()].slice(0, MAX_LOOKUPS)) {
      try {
        const user = await keycloak.getUser(sub);
        if (user === null || !user.enabled) gone.push(sub);
      } catch (err) {
        // Keycloak unreachable or erroring: never kick anyone on a failed lookup.
        log.warn({ err }, 'deprovision reconcile: Keycloak lookup failed, skipping');
        return gone.length ? this.finish(gone) : [];
      }
    }
    return this.finish(gone);
  }

  private async finish(subs: string[]) {
    for (const sub of subs) await this.deprovision(sub, 'reconcile');
    return subs;
  }
}
