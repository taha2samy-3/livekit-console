import { ParticipantInfo, Room, TrackInfo } from '@livekit/protocol';
import { pino } from 'pino';
import { actorFromClaims, type Actor } from '../auth/actor.js';
import type { OidcPort } from '../http/auth-plugin.js';
import type { SessionStore } from '../auth/sessions.js';
import { AuditWriter, type AuditEntry } from '../services/audit.js';
import { ProjectRegistry, type ProjectContext } from '../services/projects.js';
import { LiveKitAdapter } from '../livekit/adapter.js';
import type { Db } from '../db/client.js';
import type { Role } from '@lkc/shared';

export const silentLog = pino({ level: 'silent' });

const conn = {
  id: '00000000-0000-7000-8000-0000000000c1',
  name: 'test',
  url: 'http://lk.invalid',
  apiKey: 'k',
  apiSecretRef: 'X',
  mode: 'shared' as const,
  prometheusUrl: null,
  status: 'ok',
  lastWebhookAt: null,
  createdAt: new Date(0),
};

export function project(slug: string, i: number): ProjectContext {
  return {
    id: `00000000-0000-7000-8000-00000000000${i}`,
    slug,
    name: slug,
    connectionId: conn.id,
    roomPrefix: `${slug}--`,
    keycloakGroup: `/projects/${slug}`,
    archivedAt: null,
    createdAt: new Date(0),
    connection: conn,
  };
}

export const PROJECTS = [project('support', 1), project('sales', 2)];

export class FakeRegistry extends ProjectRegistry {
  constructor(private readonly list = PROJECTS) {
    super(null as unknown as Db);
  }
  override async all() {
    return this.list;
  }
  override async connection(id: string) {
    return id === conn.id ? conn : undefined;
  }
}

export class MemoryAudit extends AuditWriter {
  readonly entries: AuditEntry[] = [];
  constructor() {
    super(null as unknown as Db, silentLog);
  }
  override async write(e: AuditEntry) {
    this.entries.push(e);
  }
}

/** In-memory LiveKit with one room per project (`<slug>--r1`) and one participant `u1`. */
export class FakeLiveKit extends LiveKitAdapter {
  readonly calls: string[] = [];
  override rooms() {
    const track = new TrackInfo({ sid: 'TR_abc', muted: false });
    const participant = new ParticipantInfo({ sid: 'PA_1', identity: 'u1', tracks: [track] });
    const rooms = PROJECTS.map((p) => new Room({ sid: `RM_${p.slug}`, name: `${p.slug}--r1` }));
    const log = (m: string) => this.calls.push(m);
    return {
      listRooms: async (names?: string[]) =>
        names ? rooms.filter((r) => names.includes(r.name)) : rooms,
      createRoom: async (o: { name: string }) => (
        log('createRoom'),
        new Room({ sid: 'RM_new', name: o.name })
      ),
      deleteRoom: async () => void log('deleteRoom'),
      updateRoomMetadata: async (name: string, metadata: string) => (
        log('updateRoomMetadata'),
        new Room({ name, metadata })
      ),
      listParticipants: async () => [participant],
      getParticipant: async () => participant,
      removeParticipant: async () => void log('removeParticipant'),
      mutePublishedTrack: async (_r: string, _i: string, sid: string, muted: boolean) => (
        log('mutePublishedTrack'),
        new TrackInfo({ sid, muted })
      ),
      updateParticipant: async () => (log('updateParticipant'), participant),
    } as unknown as ReturnType<LiveKitAdapter['rooms']>;
  }
}

/** Bearer `test:<role>:<project,project>` → actor. Anything else is rejected. */
export const fakeOidc: OidcPort = {
  refresh: async () => {
    throw new Error('not used');
  },
  actorFromSessionTokens: () => {
    throw new Error('not used');
  },
  verifyBearer: async (token, extra): Promise<Actor> => {
    const [tag, role, projects = ''] = token.split(':');
    if (tag !== 'test' || !role) throw new Error('bad token');
    return actorFromClaims(
      {
        sub: `sub-${role}`,
        name: role,
        groups: projects
          .split(',')
          .filter(Boolean)
          .map((p) => `/projects/${p}`),
        resource_access: { 'livekit-console': { roles: [role] } },
        azp: 'svc-test',
      },
      { via: 'service', roleClientId: 'livekit-console', ...extra },
    );
  },
};

export const bearer = (role: Role, projects = 'support') => ({
  authorization: `Bearer test:${role}:${projects}`,
});

export const noSessions = { load: async () => null } as unknown as SessionStore;

/**
 * A Db stand-in for route-level tests: the first statement of a transaction is `set_config`, the
 * second is the session row query, anything after returns no rows. Not a SQL engine; the real
 * queries are covered by the integration tests.
 */
export const FAKE_SESSION_ID = '0193f002-0000-7000-8000-000000000001';
export function fakeSessionDb(): never {
  const row = {
    id: FAKE_SESSION_ID,
    room_name: 'support--r1',
    started_at: new Date('2026-01-01T12:00:00Z'),
    ended_at: new Date('2026-01-01T12:46:00Z'),
    ended_reason: 'finished',
    peak_participants: 4,
    has_recording: false,
    has_sip: false,
    has_agent: true,
    aborted: '0',
    // participant_sessions columns (where-is) and audit_log columns, so one fake serves all services
    // overview (recent events, series)
    received_at: new Date('2026-01-01T12:00:00Z'),
    event: 'room_started',
    t: new Date('2026-01-01T12:00:00Z'),
    n: '2',
    identity: 'u1',
    name: 'U',
    joined_at: new Date('2026-01-01T12:00:00Z'),
    left_at: null,
    at: new Date('2026-01-01T12:00:00Z'),
    actor_sub: 'u1',
    actor_name: 'U',
    via: 'web',
    action: 'room.create',
    target_type: null,
    target_id: null,
    result: 'success',
    ip: null,
    details: null,
  };
  return {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      let n = 0;
      return fn({ execute: async () => ({ rows: n++ === 1 ? [row] : [] }) });
    },
  } as never;
}
