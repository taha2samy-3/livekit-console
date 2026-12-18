/* global open, __ENV, __VU, __ITER */
// k6: the read-heavy API under load, one session per virtual user (the limit is 300 req/min per session).
import http from 'k6/http';
import { check, sleep } from 'k6';

const { sessions } = JSON.parse(open('./sessions.json'));
const base = __ENV.LOAD_API_URL || 'http://127.0.0.1:3000';
const p = (path) => `${base}/api/v1/projects/support${path}`;

export const options = {
  scenarios: { api: { executor: 'constant-vus', vus: sessions.length, duration: '60s' } },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:rooms}': ['p(95)<500'],
    'http_req_duration{endpoint:sessions}': ['p(95)<500'],
    'http_req_duration{endpoint:overview}': ['p(95)<800'],
    // Phase 2 read paths (doc/20 M6): one of them per iteration, to stay under 300 req/min.
    'http_req_duration{endpoint:egress}': ['p(95)<800'],
    'http_req_duration{endpoint:sip_calls}': ['p(95)<500'],
    'http_req_duration{endpoint:sip_trunks}': ['p(95)<800'],
    'http_req_duration{endpoint:events_tail}': ['p(95)<800'],
  },
};

const PHASE2 = [
  ['egress', '/egress?status=all&limit=50'],
  ['sip_calls', '/sip/calls?state=all&limit=50'],
  ['sip_trunks', '/sip/trunks'],
  ['events_tail', '/wide-events/tail?room=load-room'],
];

export default function () {
  const headers = { Cookie: `lkc_session=${sessions[(__VU - 1) % sessions.length]}` };
  for (const [endpoint, path] of [
    ['rooms', '/rooms'],
    ['sessions', '/sessions?range=24h&limit=50'],
    ['overview', '/overview'],
    PHASE2[__ITER % PHASE2.length],
  ]) {
    const res = http.get(p(path), { headers, tags: { endpoint } });
    check(res, { [`${endpoint} 200`]: (r) => r.status === 200 });
  }
  sleep(1);
}
