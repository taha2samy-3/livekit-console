import {
  AgentDispatch,
  EgressInfo,
  IngressInfo,
  ParticipantInfo,
  Room,
  SIPDispatchRuleInfo,
  SIPInboundTrunkInfo,
  SIPOutboundTrunkInfo,
  SIPParticipantInfo,
  TrackInfo,
} from '@livekit/protocol';
import { pino } from 'pino';
import { actorFromClaims, type Actor } from '../auth/actor.js';
import type { OidcPort } from '../http/auth-plugin.js';
import type { SessionStore } from '../auth/sessions.js';
import { AuditWriter, type AuditEntry } from '../services/audit.js';
import { ProjectRegistry, type ProjectContext } from '../services/projects.js';
import { LiveKitAdapter } from '../livekit/adapter.js';
import type { Db } from '../db/client.js';
import type { Role } from '@lkc/shared';
import type { ObjectStore } from '../storage/s3.js';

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
      moveParticipant: async () => void log('moveParticipant'),
      forwardParticipant: async () => void log('forwardParticipant'),
      // PerformRpc goes through the SDK's Twirp client (P3-08).
      rpc: { request: async () => (log('performRpc'), { payload: 'pong' }) },
      authHeader: async () => ({ Authorization: 'Bearer x' }),
    } as unknown as ReturnType<LiveKitAdapter['rooms']>;
  }

  override egress() {
    const log = (m: string) => this.calls.push(m);
    const started = async () => (log('startEgress'), new EgressInfo({ egressId: 'EG_1' }));
    return {
      startRoomCompositeEgress: started,
      startWebEgress: started,
      startParticipantEgress: started,
      startTrackCompositeEgress: started,
      startTrackEgress: started,
      stopEgress: async () => (log('stopEgress'), new EgressInfo({ egressId: 'EG_1' })),
      updateLayout: async () => (log('updateLayout'), new EgressInfo()),
      updateStream: async () => (log('updateStream'), new EgressInfo()),
      listEgress: async () => [],
    } as unknown as ReturnType<LiveKitAdapter['egress']>;
  }

  override ingress() {
    const log = (m: string) => this.calls.push(m);
    return {
      listIngress: async () => [],
      createIngress: async () => (
        log('createIngress'),
        new IngressInfo({
          ingressId: 'IN_1',
          streamKey: 'secret-key',
          url: 'rtmp://lk.invalid/live',
        })
      ),
      deleteIngress: async () => (log('deleteIngress'), new IngressInfo()),
    } as unknown as ReturnType<LiveKitAdapter['ingress']>;
  }

  override sip() {
    const log = (m: string) => this.calls.push(m);
    const inbound = new SIPInboundTrunkInfo({
      sipTrunkId: 'ST_1',
      name: 'in',
      numbers: ['+201000000001'],
    });
    return {
      listSipInboundTrunk: async () => [inbound],
      listSipOutboundTrunk: async () => [],
      createSipInboundTrunk: async () => (log('createSipInboundTrunk'), inbound),
      createSipOutboundTrunk: async () => (
        log('createSipOutboundTrunk'),
        new SIPOutboundTrunkInfo({ sipTrunkId: 'ST_2', name: 'out', address: 'sip.invalid' })
      ),
      deleteSipTrunk: async () => void log('deleteSipTrunk'),
      listSipDispatchRule: async () => [],
      createSipDispatchRule: async () => (
        log('createSipDispatchRule'),
        new SIPDispatchRuleInfo({ sipDispatchRuleId: 'SDR_1', name: 'r', trunkIds: ['ST_1'] })
      ),
      deleteSipDispatchRule: async () => void log('deleteSipDispatchRule'),
      createSipParticipant: async () => (
        log('createSipParticipant'),
        new SIPParticipantInfo({
          participantId: 'PA_sip',
          participantIdentity: 'sip_1',
          sipCallId: 'SCL_1',
        })
      ),
      transferSipParticipant: async () => void log('transferSipParticipant'),
    } as unknown as ReturnType<LiveKitAdapter['sip']>;
  }

  override agentDispatch() {
    const log = (m: string) => this.calls.push(m);
    return {
      listDispatch: async () => [],
      createDispatch: async (room: string, agentName: string) => (
        log('createDispatch'),
        new AgentDispatch({ id: 'AD_1', agentName, room })
      ),
      deleteDispatch: async () => void log('deleteDispatch'),
    } as unknown as ReturnType<LiveKitAdapter['agentDispatch']>;
  }

  override async participantToken() {
    this.calls.push('participantToken');
    return 'jwt';
  }
}

/** S3 stand-in: no network, fixed URL. */
export const fakeStore: ObjectStore = {
  test: async () => undefined,
  presignGet: async () => 'https://s3.invalid/object?sig=x',
  delete: async () => undefined,
  credentials: () => ({ accessKeyId: 'a', secretAccessKey: 'b' }),
};

/**
 * A Db for the Phase 2 route tests: every statement after `set_config` returns one row that has
 * the columns of every media table (storage target, egress job, preset, recording, ingress,
 * webhook event). Like fakeSessionDb it is not a SQL engine.
 */
export function fakeMediaDb(): never {
  const at = new Date('2026-01-01T12:00:00Z');
  const row = {
    id: FAKE_SESSION_ID,
    name: 'x',
    bucket: 'bkt',
    region: '',
    endpoint: null,
    force_path_style: true,
    path_prefix: '',
    credentials_ref: 'DEV_S3',
    created_at: at,
    egress_id: 'EG_1',
    room_name: null,
    type: 'rtmp',
    status: 'EGRESS_ACTIVE',
    request: {},
    started_by_sub: 'u1',
    started_at: at,
    ended_at: null,
    error: null,
    options: {},
    storage_target_id: FAKE_SESSION_ID,
    object_key: 'r1/a.mp4',
    content_type: 'video/mp4',
    duration_ms: 1000,
    size_bytes: 10,
    expires_at: null,
    legal_hold: false,
    ingress_id: 'IN_1',
    created_by_sub: 'u1',
    event_id: 'EV_1',
    event: 'room_started',
    received_at: at,
    processed_at: at,
    payload: {},
    last: at,
    n: '0',
    errors: '0',
    v: null,
    // Phase 2 ops (SIP, agents, wide events, settings)
    resource_id: 'ST_1',
    sip_call_id: 'SCL_1',
    direction: 'inbound',
    trunk_id: 'ST_1',
    from_number: '+201000000002',
    to_number: '+201000000001',
    participant_identity: 'sip_1',
    end_reason: null,
    agent_name: 'bot',
    description: '',
    health_url: null,
    health_ok: null,
    health_checked_at: null,
    health_error: null,
    ts_start: at,
    ts_end: at,
    identity: 'u1',
    kind: 'standard',
    trace_id: null,
    attrs: {},
    query: { type: 'participant.session', filters: [], groupBy: [], range: '24h' },
    settings: {},
    // Phase 3 (automations, alerts, channels)
    enabled: true,
    trigger: { type: 'event', event: 'room_started' },
    conditions: [],
    actions: [{ type: 'end_room' }],
    updated_at: at,
    last_run_at: null,
    last_status: null,
    at,
    detail: {},
    threshold: 1,
    window_minutes: 5,
    channel_ids: [],
    state: 'ok',
    last_value: null,
    last_eval_at: null,
    last_change_at: null,
    config: { urlRef: 'ALERTS_URL' },
    rule_id: FAKE_SESSION_ID,
    value: 0,
    message: 'x',
    automation_id: FAKE_SESSION_ID,
  };
  return {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      let n = 0;
      return fn({
        execute: async () => (n++ === 0 ? { rows: [], rowCount: 0 } : { rows: [row], rowCount: 1 }),
      });
    },
  } as never;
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
