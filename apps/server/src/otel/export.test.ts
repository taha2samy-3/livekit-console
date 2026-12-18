import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  OtlpSender,
  PiiPolicy,
  metricsFromWide,
  parseHeaders,
  piiKeyFor,
  roomTrace,
  spanIdFor,
  traceIdFor,
  webhookLog,
  wideLog,
  type ParticipantRow,
  type WideRow,
} from './export.js';

const key = piiKeyFor('a-test-secret-of-some-length', 'project-1');
const t0 = new Date('2026-12-01T12:00:00Z');
const t1 = new Date('2026-12-01T12:10:00Z');

const IDENTITY = 'sara.ali@example.com';
const NAME = 'Sara Ali';
const PHONE = '+201001234567';

const participant: ParticipantRow = {
  participant_sid: 'PA_1',
  identity: IDENTITY,
  name: NAME,
  kind: 'sip',
  kc_sub: 'kc-sub-123',
  joined_at: t0,
  left_at: t1,
  left_reason: 'aborted',
  agent_name: null,
  sip_from: PHONE,
  sip_to: '+20229999999',
  tracks: [{ at: t0, event: 'published', kind: 'audio', source: 'microphone' }],
};
const room = {
  id: 'r',
  room_sid: 'RM_abc',
  room: 'ticket-1',
  started_at: t0,
  ended_at: t1,
  ended_reason: 'finished',
};

describe('deterministic ids (doc/12 §3.2)', () => {
  it('match the documented formula, so agents can compute them', () => {
    const expected = createHash('sha256').update('livekit-room:RM_abc').digest('hex').slice(0, 32);
    expect(traceIdFor('RM_abc')).toBe(expected);
    expect(traceIdFor('RM_abc')).toHaveLength(32);
    expect(spanIdFor('participant', 'PA_1')).toBe(
      createHash('sha256').update('participant:PA_1').digest('hex').slice(0, 16),
    );
  });

  it('are stable across calls and differ between rooms', () => {
    expect(traceIdFor('RM_abc')).toBe(traceIdFor('RM_abc'));
    expect(traceIdFor('RM_abc')).not.toBe(traceIdFor('RM_abd'));
  });

  it('the trace has a root and children pointing at it', () => {
    const spans = roomTrace(room, [participant], [], [], new PiiPolicy('full', key));
    expect(spans[0]!.spanId).toBe(spanIdFor('room', 'RM_abc'));
    expect((spans[1] as { parentSpanId?: string }).parentSpanId).toBe(spans[0]!.spanId);
    expect(spans.every((s) => s.traceId === traceIdFor('RM_abc'))).toBe(true);
    expect(spans[1]!.status.code).toBe(2); // aborted → ERROR
  });
});

describe('PII modes (doc/12 §3.4) — nothing leaks', () => {
  const dump = (mode: 'hashed' | 'none' | 'full') => {
    const pii = new PiiPolicy(mode, key);
    const wide: WideRow = {
      id: 'w',
      type: 'participant.session',
      ts_end: t1,
      duration_ms: 600000,
      room_name: 'ticket-1',
      identity: IDENTITY,
      kind: 'sip',
      status: 'aborted',
      trace_id: traceIdFor('RM_abc'),
      attrs: { name: NAME, user_id: 'kc-sub-123', sip_from: PHONE, has_audio: true },
    };
    return JSON.stringify([
      roomTrace(
        room,
        [participant],
        [],
        [
          {
            sip_call_id: 'SCL',
            direction: 'inbound',
            trunk_id: 'ST',
            from_number: PHONE,
            to_number: PHONE,
            started_at: t0,
            ended_at: t1,
            end_reason: null,
          },
        ],
        pii,
      ),
      webhookLog(
        {
          id: '1',
          event: 'participant_joined',
          event_id: 'EV',
          room_name: 'p--ticket-1',
          received_at: t0,
          payload: {
            room: { sid: 'RM_abc' },
            participant: { sid: 'PA_1', identity: IDENTITY, name: NAME },
          },
        },
        'ticket-1',
        pii,
      ),
      wideLog(wide, pii),
    ]);
  };

  it('hashed: no identity, name, user id or full number anywhere', () => {
    const out = dump('hashed');
    for (const secret of [IDENTITY, NAME, 'kc-sub-123', PHONE, '1001234567'])
      expect(out).not.toContain(secret);
    expect(out).toContain('…4567');
  });

  it('hashed identities are stable per project and differ between projects', () => {
    const a = new PiiPolicy('hashed', key).identity(IDENTITY);
    expect(new PiiPolicy('hashed', key).identity(IDENTITY)).toBe(a);
    expect(
      new PiiPolicy('hashed', piiKeyFor('a-test-secret-of-some-length', 'project-2')).identity(
        IDENTITY,
      ),
    ).not.toBe(a);
  });

  it('none: no identity, hash, name or number', () => {
    const out = dump('none');
    for (const secret of [
      IDENTITY,
      NAME,
      'kc-sub-123',
      PHONE,
      '4567',
      'livekit.participant.identity',
    ])
      expect(out).not.toContain(secret);
  });

  it('full: everything as-is', () => {
    const out = dump('full');
    for (const v of [IDENTITY, NAME, PHONE]) expect(out).toContain(v);
  });
});

describe('metrics (doc/12 §3.2)', () => {
  it('never use room or identity as attributes', () => {
    const ev = (type: string, attrs: Record<string, unknown> = {}): WideRow => ({
      id: type,
      type,
      ts_end: t1,
      duration_ms: 1000,
      room_name: 'ticket-1',
      identity: IDENTITY,
      kind: 'standard',
      status: 'aborted',
      trace_id: null,
      attrs,
    });
    const m = metricsFromWide(
      'support',
      [
        ev('room.session'),
        ev('participant.session'),
        ev('egress.job', { egress_type: 'room_composite' }),
        ev('sip.call', { sip_direction: 'inbound' }),
      ],
      { rooms: 2, participants: { standard: 3 } },
      t0,
      t1,
    );
    const out = JSON.stringify(m);
    expect(out).not.toContain('ticket-1');
    expect(out).not.toContain(IDENTITY);
    const names = m.map((x) => x.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'livekit.rooms.active',
        'livekit.room.sessions',
        'livekit.participant.aborted',
        'livekit.egress.jobs',
        'livekit.sip.calls',
        'livekit.sip.call.duration',
      ]),
    );
  });
});

describe('sender', () => {
  it('parses OTEL_EXPORTER_OTLP_HEADERS format', () => {
    expect(parseHeaders('Authorization=Bearer%20x, X-Org = 1')).toEqual({
      Authorization: 'Bearer x',
      'X-Org': '1',
    });
  });

  it('posts JSON to /v1/<signal> and throws on non-2xx', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 200 }));
    await new OtlpSender('http://c:4318/', { a: 'b' }, fetchFn as never).send('traces', {});
    expect(fetchFn).toHaveBeenCalledWith(
      'http://c:4318/v1/traces',
      expect.objectContaining({ method: 'POST' }),
    );
    const bad = new OtlpSender(
      'http://c:4318',
      {},
      (async () => new Response('', { status: 503 })) as never,
    );
    await expect(bad.send('logs', {})).rejects.toThrow(/503/);
  });
});
