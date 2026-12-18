// 100 live SSE clients (5 per signed-in user): a new room must reach every one of them in under 3 s.
import { readFileSync } from 'node:fs';
import { API, createRoom, deleteRoom, percentile, PROJECT, STREAMS_PER_USER } from './common.mjs';

const { sessions } = JSON.parse(readFileSync(new URL('./sessions.json', import.meta.url), 'utf8'));
const PROBES = 10;
const created = new Map(); // room -> ms when LiveKit was asked to create it
const latencies = [];
const seen = new Set(); // `${stream}:${room}`
let opened = 0;
const aborts = [];

async function stream(cookie, id) {
  const ac = new AbortController();
  aborts.push(ac);
  const res = await fetch(`${API}/api/v1/projects/${PROJECT}/events/stream`, {
    headers: { cookie: `lkc_session=${cookie}`, accept: 'text/event-stream' },
    signal: ac.signal,
  });
  if (res.status !== 200) throw new Error(`stream ${id}: HTTP ${res.status}`);
  opened++;
  const dec = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!frame.includes('event: room.started')) continue;
        for (const [room, t0] of created) {
          const key = `${id}:${room}`;
          if (frame.includes(`"${room}"`) && !seen.has(key)) {
            seen.add(key);
            latencies.push(Date.now() - t0);
          }
        }
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  }
}

const clients = [];
sessions.forEach((cookie, u) => {
  for (let k = 0; k < STREAMS_PER_USER; k++) clients.push(stream(cookie, `${u}.${k}`));
});
await new Promise((r) => setTimeout(r, 5000));
if (opened !== clients.length) {
  console.error(`only ${opened}/${clients.length} streams opened`);
  process.exit(1);
}

const rooms = [];
for (let i = 0; i < PROBES; i++) {
  const room = `sse-probe-${Date.now().toString(36)}-${i}`;
  created.set(room, Date.now());
  rooms.push(room);
  await createRoom(`${PROJECT}--${room}`);
  await new Promise((r) => setTimeout(r, 500));
}
await new Promise((r) => setTimeout(r, 8000));
aborts.forEach((a) => a.abort());
await Promise.allSettled(clients);
await Promise.all(rooms.map((r) => deleteRoom(`${PROJECT}--${r}`)));

const expected = opened * PROBES;
const p95 = percentile(latencies, 95);
console.log(
  JSON.stringify({
    streams: opened,
    expected,
    delivered: latencies.length,
    p50: percentile(latencies, 50),
    p95,
    max: Math.max(...latencies),
  }),
);
if (latencies.length < expected || !(p95 < 3000)) {
  console.error('SSE load test failed: events missing or p95 >= 3000 ms');
  process.exit(1);
}
