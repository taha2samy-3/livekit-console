// CI smoke check for the Phase 2 media stack (`--profile media --profile sip`):
// the services stay up and the server can reach them through Redis.
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

const LK = 'http://127.0.0.1:7880';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(video, sip) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ iss: 'devkey', nbf: now, exp: now + 300, video, ...(sip ? { sip } : {}) });
  const sig = createHmac('sha256', 'devsecret-devsecret-devsecret-devsecret')
    .update(`${head}.${body}`)
    .digest('base64url');
  return `${head}.${body}.${sig}`;
}
async function twirp(service, method, body, video, sip) {
  const res = await fetch(`${LK}/twirp/livekit.${service}/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token(video, sip)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${service}/${method}: ${res.status} ${text}`);
  return JSON.parse(text);
}

const running = execFileSync(
  'docker',
  ['compose', '-f', 'deploy/dev/compose.yaml', 'ps', '--status', 'running', '--services'],
  { encoding: 'utf8' },
);
for (const svc of ['redis', 'livekit', 'egress', 'ingress', 'sip']) {
  if (!running.split('\n').includes(svc)) throw new Error(`${svc} is not running:\n${running}`);
}

// Ingress: CreateIngress needs a live ingress service behind Redis, so this proves the wiring.
const ing = await twirp(
  'Ingress',
  'CreateIngress',
  {
    inputType: 'RTMP_INPUT',
    name: 'ci-smoke',
    roomName: 'ci-smoke',
    participantIdentity: 'ci-smoke',
  },
  { ingressAdmin: true },
);
await twirp(
  'Ingress',
  'DeleteIngress',
  { ingressId: ing.ingressId ?? ing.ingress_id },
  { ingressAdmin: true },
);

// Egress and SIP: the list calls go through the server to their stores.
await twirp('Egress', 'ListEgress', {}, { roomRecord: true });
await twirp('SIP', 'ListSIPInboundTrunk', {}, {}, { admin: true });
console.log('media stack OK: redis, livekit, egress, ingress, sip');
