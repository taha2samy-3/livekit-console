import { createHash, createHmac } from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { PiiMode, PlatformTelemetry } from '@lkc/shared';
import { resolveSecret } from '../livekit/adapter.js';
import { loadPlatformTelemetry, readSettings } from '../services/settings.js';

// ───────────── Deterministic ids (doc/12 §3.2) ─────────────

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
/** First 16 bytes of SHA-256("livekit-room:" + room_sid): any agent that knows the sid can join the trace. */
export const traceIdFor = (roomSid: string) => sha256Hex(`livekit-room:${roomSid}`).slice(0, 32);
/** First 8 bytes of SHA-256("<kind>:" + sid). */
export const spanIdFor = (kind: 'room' | 'participant' | 'egress' | 'sip', sid: string) =>
  sha256Hex(`${kind}:${sid}`).slice(0, 16);

// ───────────── PII (doc/12 §3.4) ─────────────

/** Per-project HMAC key: derived, so one secret serves every project and no key is stored. */
export const piiKeyFor = (secret: string, projectId: string) =>
  createHmac('sha256', secret).update(`otel-pii:${projectId}`).digest();

const IDENTITY_KEYS = new Set(['livekit.participant.identity', 'user.id']);
const PHONE_KEYS = new Set(['livekit.sip.from', 'livekit.sip.to']);
const NAME_KEYS = new Set(['livekit.participant.name']);

export class PiiPolicy {
  constructor(
    readonly mode: PiiMode,
    private readonly key: Buffer,
  ) {}

  identity(v: string | null | undefined): string | undefined {
    if (!v || this.mode === 'none') return undefined;
    if (this.mode === 'full') return v;
    return createHmac('sha256', this.key).update(v).digest('hex').slice(0, 32);
  }
  phone(v: string | null | undefined): string | undefined {
    if (!v || this.mode === 'none') return undefined;
    if (this.mode === 'full') return v;
    return `…${v.replace(/\D/g, '').slice(-4)}`;
  }
  name(v: string | null | undefined): string | undefined {
    return this.mode === 'full' && v ? v : undefined;
  }
  /** Applies the policy to a whole attribute map; undefined values are dropped. */
  attrs(a: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(a)) {
      const s = typeof v === 'string' ? v : null;
      const val = IDENTITY_KEYS.has(k)
        ? this.identity(s)
        : PHONE_KEYS.has(k)
          ? this.phone(s)
          : NAME_KEYS.has(k)
            ? this.name(s)
            : v;
      if (val !== undefined && val !== null) out[k] = val;
    }
    return out;
  }
  /** Free text (log bodies) may carry identities: only `full` keeps it. */
  text(full: string, safe: string): string {
    return this.mode === 'full' ? full : safe;
  }
}

// ───────────── OTLP/JSON encoding ─────────────

type AnyValue =
  { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
export type KeyValue = { key: string; value: AnyValue };

export function kv(a: Record<string, unknown>): KeyValue[] {
  const out: KeyValue[] = [];
  for (const [key, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'boolean') out.push({ key, value: { boolValue: v } });
    else if (typeof v === 'number')
      out.push({ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } });
    else out.push({ key, value: { stringValue: String(v) } });
  }
  return out;
}

const nanos = (d: Date | string) => `${BigInt(new Date(d).getTime()) * 1_000_000n}`;
const SCOPE = { name: 'livekit-console', version: '2' };
const STATUS_OK = { code: 1 };
const statusError = (message: string) => ({ code: 2, message });

export type ResourceCtx = { project: string; connection?: string | undefined; environment: string };
const resource = (r: ResourceCtx) => ({
  attributes: kv({
    'service.name': 'livekit',
    'service.namespace': 'livekit',
    'deployment.environment.name': r.environment,
    'livekit.project': r.project,
    'livekit.connection': r.connection,
  }),
});

// ───────────── Traces: one room session = one trace ─────────────

export type RoomRow = {
  id: string;
  room_sid: string;
  room: string;
  started_at: Date;
  ended_at: Date;
  ended_reason: string | null;
};
export type ParticipantRow = {
  participant_sid: string;
  identity: string;
  name: string | null;
  kind: string;
  kc_sub: string | null;
  joined_at: Date;
  left_at: Date | null;
  left_reason: string | null;
  agent_name: string | null;
  sip_from: string | null;
  sip_to: string | null;
  tracks: Array<{ at: Date; event: string; kind: string | null; source: string | null }>;
};
export type EgressRow = {
  egress_id: string;
  type: string;
  status: string;
  started_at: Date;
  ended_at: Date;
  error: string | null;
};
export type SipRow = {
  sip_call_id: string;
  direction: string;
  trunk_id: string | null;
  from_number: string | null;
  to_number: string | null;
  started_at: Date;
  ended_at: Date;
  end_reason: string | null;
};

export function roomTrace(
  r: RoomRow,
  parts: ParticipantRow[],
  egress: EgressRow[],
  sip: SipRow[],
  pii: PiiPolicy,
) {
  const traceId = traceIdFor(r.room_sid);
  const root = spanIdFor('room', r.room_sid);
  const roomAttrs = { 'livekit.room.name': r.room, 'livekit.room.sid': r.room_sid };
  const spans = [
    {
      traceId,
      spanId: root,
      name: 'livekit.room',
      kind: 1,
      startTimeUnixNano: nanos(r.started_at),
      endTimeUnixNano: nanos(r.ended_at),
      attributes: kv({ ...roomAttrs, 'livekit.room.ended_reason': r.ended_reason }),
      status: r.ended_reason === 'reconciled' ? statusError('reconciled') : STATUS_OK,
    },
    ...parts.map((p) => {
      const aborted = p.left_reason === 'aborted';
      return {
        traceId,
        spanId: spanIdFor('participant', p.participant_sid),
        parentSpanId: root,
        name: 'livekit.participant',
        kind: 1,
        startTimeUnixNano: nanos(p.joined_at),
        endTimeUnixNano: nanos(p.left_at ?? r.ended_at),
        attributes: kv(
          pii.attrs({
            ...roomAttrs,
            'livekit.participant.sid': p.participant_sid,
            'livekit.participant.identity': p.identity,
            'livekit.participant.name': p.name,
            'livekit.participant.kind': p.kind,
            'livekit.participant.disconnect_reason': p.left_reason,
            'livekit.agent.name': p.agent_name,
            'livekit.sip.from': p.sip_from,
            'livekit.sip.to': p.sip_to,
            'user.id': p.kc_sub,
            'error.type': aborted ? 'aborted' : undefined,
          }),
        ),
        events: p.tracks.map((t) => ({
          timeUnixNano: nanos(t.at),
          name: `track_${t.event}`,
          attributes: kv({ 'livekit.track.type': t.kind, 'livekit.track.source': t.source }),
        })),
        status: aborted ? statusError('aborted') : STATUS_OK,
      };
    }),
    ...egress.map((e) => ({
      traceId,
      spanId: spanIdFor('egress', e.egress_id),
      parentSpanId: root,
      name: 'livekit.egress',
      kind: 1,
      startTimeUnixNano: nanos(e.started_at),
      endTimeUnixNano: nanos(e.ended_at),
      attributes: kv({
        ...roomAttrs,
        'livekit.egress.id': e.egress_id,
        'livekit.egress.type': e.type,
        'livekit.egress.status': e.status,
        'error.type': e.status === 'failed' ? 'egress_failed' : undefined,
      }),
      status: e.status === 'failed' ? statusError(e.error ?? 'failed') : STATUS_OK,
    })),
    ...sip.map((s) => ({
      traceId,
      spanId: spanIdFor('sip', s.sip_call_id),
      parentSpanId: root,
      name: 'livekit.sip.call',
      kind: 1,
      startTimeUnixNano: nanos(s.started_at),
      endTimeUnixNano: nanos(s.ended_at),
      attributes: kv(
        pii.attrs({
          ...roomAttrs,
          'livekit.sip.call_id': s.sip_call_id,
          'livekit.sip.trunk_id': s.trunk_id,
          'livekit.sip.direction': s.direction,
          'livekit.sip.from': s.from_number,
          'livekit.sip.to': s.to_number,
          'livekit.sip.end_reason': s.end_reason,
        }),
      ),
      status: STATUS_OK,
    })),
  ];
  return spans;
}

export const tracesPayload = (res: ResourceCtx, spans: unknown[]) => ({
  resourceSpans: [{ resource: resource(res), scopeSpans: [{ scope: SCOPE, spans }] }],
});

// ───────────── Logs: webhook events, wide events, audit ─────────────

export type WebhookRow = {
  id: string;
  event: string;
  event_id: string;
  room_name: string | null;
  received_at: Date;
  payload: {
    room?: { sid?: string };
    participant?: { sid?: string; identity?: string; name?: string };
    egressInfo?: { egressId?: string; status?: string };
  };
};

const WARN_EVENTS = new Set(['participant_connection_aborted']);

export function webhookLog(w: WebhookRow, shortRoom: string | null, pii: PiiPolicy) {
  const roomSid = w.payload.room?.sid;
  const p = w.payload.participant;
  const warn = WARN_EVENTS.has(w.event) || w.payload.egressInfo?.status === 'EGRESS_FAILED';
  const who = pii.identity(p?.identity) ?? '';
  return {
    timeUnixNano: nanos(w.received_at),
    eventName: `livekit.${w.event}`,
    severityNumber: warn ? 13 : 9,
    severityText: warn ? 'WARN' : 'INFO',
    body: {
      stringValue: pii.text(
        `${w.event} ${p?.name ?? p?.identity ?? ''} ${shortRoom ?? ''}`.replace(/\s+/g, ' ').trim(),
        `${w.event} ${who} ${shortRoom ?? ''}`.replace(/\s+/g, ' ').trim(),
      ),
    },
    attributes: kv(
      pii.attrs({
        'event.name': `livekit.${w.event}`,
        'livekit.event.id': w.event_id,
        'livekit.room.name': shortRoom,
        'livekit.room.sid': roomSid,
        'livekit.participant.sid': p?.sid,
        'livekit.participant.identity': p?.identity,
        'livekit.participant.name': p?.name,
        'livekit.egress.id': w.payload.egressInfo?.egressId,
      }),
    ),
    ...(roomSid ? { traceId: traceIdFor(roomSid) } : {}),
    ...(roomSid
      ? { spanId: p?.sid ? spanIdFor('participant', p.sid) : spanIdFor('room', roomSid) }
      : {}),
  };
}

export type WideRow = {
  id: string;
  type: string;
  ts_end: Date;
  duration_ms: string | number | null;
  room_name: string | null;
  identity: string | null;
  kind: string | null;
  status: string | null;
  trace_id: string | null;
  attrs: Record<string, unknown>;
};

/** Wide-event attrs: PII-bearing keys are handled, everything else is low-risk and passes. */
export function wideLog(e: WideRow, pii: PiiPolicy) {
  const { name, user_id, sip_from, sip_to, span_id, ...rest } = e.attrs as Record<string, unknown>;
  return {
    timeUnixNano: nanos(e.ts_end),
    eventName: `livekit.wide.${e.type}`,
    severityNumber: 9,
    severityText: 'INFO',
    body: { stringValue: e.type },
    attributes: kv(
      pii.attrs({
        'event.name': `livekit.wide.${e.type}`,
        'livekit.room.name': e.room_name,
        'livekit.participant.identity': e.identity,
        'livekit.participant.name': name,
        'livekit.participant.kind': e.kind,
        'livekit.status': e.status,
        'livekit.duration_ms': e.duration_ms === null ? undefined : Number(e.duration_ms),
        'user.id': user_id,
        'livekit.sip.from': sip_from,
        'livekit.sip.to': sip_to,
        ...Object.fromEntries(
          Object.entries(rest)
            .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
            .map(([k, v]) => [`livekit.${k}`, v]),
        ),
      }),
    ),
    ...(e.trace_id ? { traceId: e.trace_id } : {}),
    ...(typeof span_id === 'string' ? { spanId: span_id } : {}),
  };
}

export type AuditRow = {
  at: Date;
  actor_sub: string;
  action: string;
  outcome: string;
  target_type: string | null;
  target_id: string | null;
};

export function auditLog(a: AuditRow, pii: PiiPolicy) {
  return {
    timeUnixNano: nanos(a.at),
    eventName: 'livekit_console.audit',
    severityNumber: a.outcome === 'success' ? 9 : 13,
    severityText: a.outcome === 'success' ? 'INFO' : 'WARN',
    body: { stringValue: `${a.action} ${a.outcome}` },
    attributes: kv(
      pii.attrs({
        'event.name': 'livekit_console.audit',
        'user.id': a.actor_sub,
        'livekit_console.action': a.action,
        'livekit_console.outcome': a.outcome,
        'livekit_console.target.type': a.target_type,
        'livekit_console.target.id': a.target_id,
      }),
    ),
  };
}

export const logsPayload = (res: ResourceCtx, logRecords: unknown[]) => ({
  resourceLogs: [{ resource: resource(res), scopeLogs: [{ scope: SCOPE, logRecords }] }],
});

// ───────────── Metrics (doc/12 §3.2): no room or identity attributes ─────────────

const BOUNDS_S = [1, 5, 15, 30, 60, 300, 900, 1800, 3600, 7200];

type Point = { attrs: Record<string, string>; value: number };
function sumMetric(name: string, unit: string, pts: Point[], start: Date, end: Date) {
  return {
    name,
    unit,
    sum: {
      aggregationTemporality: 1, // DELTA: each export covers its own window
      isMonotonic: true,
      dataPoints: pts.map((p) => ({
        attributes: kv(p.attrs),
        startTimeUnixNano: nanos(start),
        timeUnixNano: nanos(end),
        asInt: String(p.value),
      })),
    },
  };
}
function gaugeMetric(name: string, pts: Point[], at: Date) {
  return {
    name,
    unit: '1',
    gauge: {
      dataPoints: pts.map((p) => ({
        attributes: kv(p.attrs),
        timeUnixNano: nanos(at),
        asInt: String(p.value),
      })),
    },
  };
}
function histMetric(
  name: string,
  groups: Map<string, { attrs: Record<string, string>; values: number[] }>,
  start: Date,
  end: Date,
) {
  return {
    name,
    unit: 's',
    histogram: {
      aggregationTemporality: 1,
      dataPoints: [...groups.values()].map(({ attrs, values }) => {
        const counts = new Array<number>(BOUNDS_S.length + 1).fill(0);
        for (const v of values) {
          const i = BOUNDS_S.findIndex((b) => v <= b);
          counts[i === -1 ? BOUNDS_S.length : i]! += 1;
        }
        return {
          attributes: kv(attrs),
          startTimeUnixNano: nanos(start),
          timeUnixNano: nanos(end),
          count: String(values.length),
          sum: values.reduce((a, b) => a + b, 0),
          bucketCounts: counts.map(String),
          explicitBounds: BOUNDS_S,
        };
      }),
    },
  };
}

/** Counters and histograms from one window of wide events, plus the active gauges. */
export function metricsFromWide(
  project: string,
  events: WideRow[],
  active: { rooms: number; participants: Record<string, number> },
  start: Date,
  end: Date,
) {
  const counters = new Map<string, Map<string, Point>>();
  const hists = new Map<string, Map<string, { attrs: Record<string, string>; values: number[] }>>();
  const count = (metric: string, attrs: Record<string, string>) => {
    const m = counters.get(metric) ?? new Map<string, Point>();
    counters.set(metric, m);
    const k = JSON.stringify(attrs);
    const p = m.get(k) ?? { attrs, value: 0 };
    p.value += 1;
    m.set(k, p);
  };
  const observe = (metric: string, attrs: Record<string, string>, seconds: number) => {
    const m = hists.get(metric) ?? new Map();
    hists.set(metric, m);
    const k = JSON.stringify(attrs);
    const g = m.get(k) ?? { attrs, values: [] };
    g.values.push(seconds);
    m.set(k, g);
  };
  const base = { 'livekit.project': project };
  for (const e of events) {
    const secs = e.duration_ms === null ? 0 : Number(e.duration_ms) / 1000;
    const a = e.attrs as Record<string, unknown>;
    switch (e.type) {
      case 'room.session':
        count('livekit.room.sessions', base);
        observe('livekit.room.duration', base, secs);
        break;
      case 'participant.session':
      case 'agent.session': {
        const at = { ...base, 'livekit.participant.kind': e.kind ?? 'standard' };
        observe('livekit.participant.duration', at, secs);
        if (e.status === 'aborted') count('livekit.participant.aborted', at);
        break;
      }
      case 'egress.job':
        count('livekit.egress.jobs', {
          ...base,
          'livekit.egress.type': String(a['egress_type'] ?? ''),
          'livekit.egress.status': e.status ?? '',
        });
        break;
      case 'sip.call': {
        const dir = String(a['sip_direction'] ?? '');
        count('livekit.sip.calls', {
          ...base,
          'livekit.sip.direction': dir,
          'livekit.sip.status': e.status ?? '',
        });
        observe('livekit.sip.call.duration', { ...base, 'livekit.sip.direction': dir }, secs);
        break;
      }
    }
  }
  return [
    gaugeMetric('livekit.rooms.active', [{ attrs: base, value: active.rooms }], end),
    gaugeMetric(
      'livekit.participants.active',
      Object.entries(active.participants).map(([kind, value]) => ({
        attrs: { ...base, 'livekit.participant.kind': kind },
        value,
      })),
      end,
    ),
    ...[...counters].map(([n, m]) => sumMetric(n, '1', [...m.values()], start, end)),
    ...[...hists].map(([n, m]) => histMetric(n, m, start, end)),
  ];
}

export const metricsPayload = (res: ResourceCtx, metrics: unknown[]) => ({
  resourceMetrics: [{ resource: resource(res), scopeMetrics: [{ scope: SCOPE, metrics }] }],
});

// ───────────── Sender ─────────────

/** `Key=Value,Key2=Value2` (the OTEL_EXPORTER_OTLP_HEADERS format), from a Secret (R5). */
export function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export type Signal = 'traces' | 'logs' | 'metrics';

export class OtlpSender {
  constructor(
    private readonly endpoint: string,
    private readonly headers: Record<string, string>,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {}

  async send(signal: Signal, body: unknown): Promise<void> {
    const url = `${this.endpoint.replace(/\/+$/, '')}/v1/${signal}`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`OTLP ${signal}: HTTP ${res.status}`);
  }
}

export function senderFor(
  t: PlatformTelemetry,
  secretsDir?: string,
  fetchFn: typeof fetch = fetch,
) {
  if (!t.endpoint) throw new Error('No OTLP endpoint configured');
  const headers = t.headersRef
    ? parseHeaders(resolveSecret(t.headersRef, process.env, secretsDir))
    : {};
  return new OtlpSender(t.endpoint, headers, fetchFn);
}

/** "Test export": one span and one log, with a fixed test room sid. */
export async function testExport(sender: OtlpSender, environment: string) {
  const now = new Date();
  const res = { project: 'console-test', environment };
  const traceId = traceIdFor('RM_console_test');
  await sender.send(
    'traces',
    tracesPayload(res, [
      {
        traceId,
        spanId: spanIdFor('room', 'RM_console_test'),
        name: 'livekit_console.test',
        kind: 1,
        startTimeUnixNano: nanos(new Date(now.getTime() - 1000)),
        endTimeUnixNano: nanos(now),
        attributes: kv({ 'livekit_console.test': true }),
        status: STATUS_OK,
      },
    ]),
  );
  await sender.send(
    'logs',
    logsPayload(res, [
      {
        timeUnixNano: nanos(now),
        eventName: 'livekit_console.test',
        severityNumber: 9,
        severityText: 'INFO',
        body: { stringValue: 'LiveKit Console test export' },
        traceId,
      },
    ]),
  );
  return { traceId };
}

// ───────────── Job `otel-export` (doc/12 §3.5) ─────────────

type Stream = 'room_spans' | 'wide_events' | 'webhook_events' | 'audit';
/** Wide events are built with a 10-minute look-back; only export what the builder has settled. */
const SETTLE_MS = 15 * 60_000;
const BATCH = 512;
const MAX_BATCHES = 20;

type ProjRow = {
  id: string;
  slug: string;
  room_prefix: string;
  connection: string;
  settings: unknown;
};

export type ExportDeps = {
  pool: pg.Pool;
  log: Logger;
  piiSecret: string;
  environment: string;
  secretsDir?: string | undefined;
  fetchFn?: typeof fetch;
  now?: () => Date;
};

/** In-memory backoff per (project, stream): 5 s · 2^failures, capped at 10 minutes. */
const nextTry = new Map<string, number>();

export async function runOtelExport(d: ExportDeps): Promise<Record<string, number>> {
  const t = await loadPlatformTelemetry(d.pool);
  const sent: Record<string, number> = {};
  if (!t.enabled || !t.endpoint) return sent;
  const sender = senderFor(t, d.secretsDir, d.fetchFn);
  const now = d.now?.() ?? new Date();
  const { rows: projects } = await d.pool.query<ProjRow>(`
    SELECT p.id, p.slug, p.room_prefix, c.name AS connection, s.settings
    FROM projects p JOIN connections c ON c.id = p.connection_id
    JOIN project_settings s ON s.project_id = p.id
    WHERE p.archived_at IS NULL AND (s.settings->'telemetry'->>'enabled')::boolean IS TRUE`);

  for (const p of projects) {
    const pii = new PiiPolicy(readSettings(p.settings).telemetry.pii, piiKeyFor(d.piiSecret, p.id));
    const res: ResourceCtx = {
      project: p.slug,
      connection: p.connection,
      environment: d.environment,
    };
    const streams: Stream[] = [];
    if (t.signals.traces) streams.push('room_spans');
    if (t.signals.logs || t.signals.metrics) streams.push('wide_events');
    if (t.signals.logs) streams.push('webhook_events');
    if (t.signals.audit) streams.push('audit');
    for (const stream of streams) {
      const key = `${p.id}:${stream}`;
      if ((nextTry.get(key) ?? 0) > Date.now()) continue;
      try {
        sent[key] = await exportStream(d.pool, sender, stream, p, res, pii, t, now);
        nextTry.delete(key);
      } catch (err) {
        const { rows } = await d.pool.query<{ failures: number }>(
          `INSERT INTO otel_export_cursors (project_id, stream, cursor_ts, last_error, failures)
           VALUES ($1, $2, $3, $4, 1)
           ON CONFLICT (project_id, stream) DO UPDATE SET last_error = EXCLUDED.last_error,
             failures = otel_export_cursors.failures + 1
           RETURNING failures`,
          [p.id, stream, now, String((err as Error).message).slice(0, 500)],
        );
        const f = rows[0]?.failures ?? 1;
        nextTry.set(key, Date.now() + Math.min(600_000, 5000 * 2 ** f));
        d.log.warn({ err, project: p.slug, stream, failures: f }, 'otel export failed');
      }
    }
  }
  return sent;
}

async function cursorOf(pool: pg.Pool, projectId: string, stream: Stream, now: Date) {
  const { rows } = await pool.query<{ cursor_ts: Date; cursor_id: string }>(
    `SELECT cursor_ts, cursor_id FROM otel_export_cursors WHERE project_id = $1 AND stream = $2`,
    [projectId, stream],
  );
  // First run: start from now (opt-in is not a backfill; "Re-export from" is).
  return rows[0] ?? { cursor_ts: new Date(now.getTime() - SETTLE_MS), cursor_id: '' };
}

async function advance(pool: pg.Pool, projectId: string, stream: Stream, ts: Date, id: string) {
  await pool.query(
    `INSERT INTO otel_export_cursors (project_id, stream, cursor_ts, cursor_id, last_success_at, failures, last_error)
     VALUES ($1, $2, $3, $4, now(), 0, NULL)
     ON CONFLICT (project_id, stream) DO UPDATE SET cursor_ts = EXCLUDED.cursor_ts, cursor_id = EXCLUDED.cursor_id,
       last_success_at = now(), failures = 0, last_error = NULL`,
    [projectId, stream, ts, id],
  );
}

const short = (prefix: string, full: string | null) =>
  full && full.startsWith(prefix) ? full.slice(prefix.length) : full;

async function exportStream(
  pool: pg.Pool,
  sender: OtlpSender,
  stream: Stream,
  p: ProjRow,
  res: ResourceCtx,
  pii: PiiPolicy,
  t: PlatformTelemetry,
  now: Date,
): Promise<number> {
  let total = 0;
  for (let b = 0; b < MAX_BATCHES; b++) {
    const c = await cursorOf(pool, p.id, stream, now);
    let last: { ts: Date; id: string } | null = null;
    let n: number;
    if (stream === 'webhook_events') {
      const { rows } = await pool.query<WebhookRow>(
        `SELECT id::text, event, event_id, room_name, received_at, payload FROM webhook_events
         WHERE project_id = $1 AND (received_at, id::text) > ($2, $3)
         ORDER BY received_at, id::text LIMIT ${BATCH}`,
        [p.id, c.cursor_ts, c.cursor_id],
      );
      if (rows.length)
        await sender.send(
          'logs',
          logsPayload(
            res,
            rows.map((w) => webhookLog(w, short(p.room_prefix, w.room_name), pii)),
          ),
        );
      n = rows.length;
      const r = rows.at(-1);
      if (r) last = { ts: r.received_at, id: r.id };
    } else if (stream === 'audit') {
      const { rows } = await pool.query<AuditRow & { id: string }>(
        `SELECT id::text, at, actor_sub, action, result AS outcome, target_type, target_id FROM audit_log
         WHERE project_id = $1 AND (at, id::text) > ($2, $3) ORDER BY at, id::text LIMIT ${BATCH}`,
        [p.id, c.cursor_ts, c.cursor_id],
      );
      if (rows.length)
        await sender.send(
          'logs',
          logsPayload(
            res,
            rows.map((a) => auditLog(a, pii)),
          ),
        );
      n = rows.length;
      const r = rows.at(-1);
      if (r) last = { ts: r.at, id: r.id };
    } else if (stream === 'wide_events') {
      const settled = new Date(now.getTime() - SETTLE_MS);
      const { rows } = await pool.query<WideRow>(
        `SELECT id::text, type, ts_end, duration_ms, room_name, identity, kind, status, trace_id, attrs
         FROM wide_events WHERE project_id = $1 AND type NOT LIKE 'console.%'
           AND (ts_end, id::text) > ($2, $3) AND ts_end <= $4
         ORDER BY ts_end, id::text LIMIT ${BATCH}`,
        [p.id, c.cursor_ts, c.cursor_id, settled],
      );
      if (rows.length && t.signals.logs)
        await sender.send(
          'logs',
          logsPayload(
            res,
            rows.map((e) => wideLog(e, pii)),
          ),
        );
      if (t.signals.metrics && (rows.length || b === 0)) {
        const act = await pool.query<{ kind: string; n: string }>(
          `SELECT ps.kind, count(*) AS n FROM participant_sessions ps
           JOIN room_sessions rs ON rs.id = ps.room_session_id
           WHERE ps.project_id = $1 AND ps.left_at IS NULL AND rs.ended_at IS NULL GROUP BY ps.kind`,
          [p.id],
        );
        const rooms = await pool.query<{ n: string }>(
          `SELECT count(*) AS n FROM room_sessions WHERE project_id = $1 AND ended_at IS NULL`,
          [p.id],
        );
        await sender.send(
          'metrics',
          metricsPayload(
            res,
            metricsFromWide(
              p.slug,
              rows,
              {
                rooms: Number(rooms.rows[0]?.n ?? 0),
                participants: Object.fromEntries(act.rows.map((r) => [r.kind, Number(r.n)])),
              },
              c.cursor_ts,
              rows.at(-1)?.ts_end ?? settled,
            ),
          ),
        );
      }
      n = rows.length;
      const r = rows.at(-1);
      if (r) last = { ts: r.ts_end, id: r.id };
    } else {
      const { rows: rooms } = await pool.query<RoomRow>(
        `SELECT id::text, room_sid, room_name AS room, started_at, ended_at, ended_reason FROM room_sessions
         WHERE project_id = $1 AND ended_at IS NOT NULL AND (ended_at, id::text) > ($2, $3)
         ORDER BY ended_at, id::text LIMIT 50`,
        [p.id, c.cursor_ts, c.cursor_id],
      );
      const spans: unknown[] = [];
      for (const r of rooms) {
        const room = short(p.room_prefix, r.room) ?? r.room;
        const { rows: parts } = await pool.query<ParticipantRow>(
          `SELECT ps.participant_sid, ps.identity, ps.name, ps.kind, ps.kc_sub, ps.joined_at, ps.left_at, ps.left_reason,
                  ps.attributes->>'lk.agent.name' AS agent_name, ps.sip_from, ps.sip_to,
                  coalesce((SELECT json_agg(json_build_object('at', te.at, 'event', te.event, 'kind', te.kind, 'source', te.source) ORDER BY te.at)
                            FROM track_events te WHERE te.participant_session_id = ps.id), '[]') AS tracks
           FROM participant_sessions ps WHERE ps.room_session_id = $1`,
          [r.id],
        );
        const { rows: eg } = await pool.query<EgressRow>(
          `SELECT egress_id, type, status, coalesce(started_at, ended_at) AS started_at, ended_at, error FROM egress_jobs
           WHERE project_id = $1 AND room_name = $2 AND ended_at IS NOT NULL AND started_at >= $3 AND started_at <= $4`,
          [p.id, room, r.started_at, r.ended_at],
        );
        const { rows: sip } = await pool.query<SipRow>(
          `SELECT sip_call_id, direction, trunk_id, from_number, to_number, started_at, ended_at, end_reason FROM sip_calls
           WHERE project_id = $1 AND room_name = $2 AND ended_at IS NOT NULL AND started_at >= $3 AND started_at <= $4`,
          [p.id, room, r.started_at, r.ended_at],
        );
        spans.push(...roomTrace({ ...r, room }, parts, eg, sip, pii));
      }
      if (spans.length) await sender.send('traces', tracesPayload(res, spans));
      n = rooms.length;
      const r = rooms.at(-1);
      if (r) last = { ts: r.ended_at, id: r.id };
    }
    if (last) await advance(pool, p.id, stream, last.ts, last.id);
    else if (b === 0) await advance(pool, p.id, stream, c.cursor_ts, c.cursor_id);
    total += n;
    if (n < (stream === 'room_spans' ? 50 : BATCH)) break;
  }
  return total;
}
