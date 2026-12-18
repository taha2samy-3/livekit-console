/**
 * CI job `otel`: sends one room trace (hashed PII), logs and metrics through the real exporter
 * code to a real OpenTelemetry Collector, then the job checks the Collector's file output.
 * Usage: tsx --conditions=source scripts/otel-smoke.ts http://127.0.0.1:4318
 */
import {
  OtlpSender,
  PiiPolicy,
  logsPayload,
  metricsFromWide,
  metricsPayload,
  piiKeyFor,
  roomTrace,
  testExport,
  traceIdFor,
  tracesPayload,
  wideLog,
} from '../src/otel/export.js';

const endpoint = process.argv[2] ?? 'http://127.0.0.1:4318';
const sender = new OtlpSender(endpoint, {});
const pii = new PiiPolicy('hashed', piiKeyFor('ci-secret-ci-secret-ci-secret', 'ci-project'));
const res = { project: 'ci', environment: 'ci' };
const t0 = new Date(Date.now() - 60_000);
const t1 = new Date();

await testExport(sender, 'ci');
await sender.send(
  'traces',
  tracesPayload(
    res,
    roomTrace(
      {
        id: 'r',
        room_sid: 'RM_ci_smoke',
        room: 'ci-room',
        started_at: t0,
        ended_at: t1,
        ended_reason: 'finished',
      },
      [
        {
          participant_sid: 'PA_ci',
          identity: 'ci-secret-identity',
          name: 'CI Person',
          kind: 'standard',
          kc_sub: null,
          joined_at: t0,
          left_at: t1,
          left_reason: 'left',
          agent_name: null,
          sip_from: null,
          sip_to: null,
          tracks: [{ at: t0, event: 'published', kind: 'audio', source: 'microphone' }],
        },
      ],
      [],
      [],
      pii,
    ),
  ),
);
const wide = {
  id: 'w',
  type: 'participant.session',
  ts_end: t1,
  duration_ms: 60000,
  room_name: 'ci-room',
  identity: 'ci-secret-identity',
  kind: 'standard',
  status: 'left',
  trace_id: traceIdFor('RM_ci_smoke'),
  attrs: {},
};
await sender.send('logs', logsPayload(res, [wideLog(wide, pii)]));
await sender.send(
  'metrics',
  metricsPayload(
    res,
    metricsFromWide('ci', [wide], { rooms: 1, participants: { standard: 1 } }, t0, t1),
  ),
);
console.log(traceIdFor('RM_ci_smoke'));
