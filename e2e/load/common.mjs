import { createHmac } from 'node:crypto';

export const KEYCLOAK = process.env.E2E_KEYCLOAK_URL ?? 'http://localhost:58080';
export const WEB = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
export const API = process.env.LOAD_API_URL ?? 'http://127.0.0.1:3000';
export const LK_HTTP = process.env.LOAD_LIVEKIT_HTTP ?? 'http://127.0.0.1:7880';
export const PROJECT = 'support';
export const USERS = Number(process.env.LOAD_USERS ?? 20);
export const ROOMS = Number(process.env.LOAD_ROOMS ?? 500);
export const STREAMS_PER_USER = 5; // the server caps open streams per user at 5 (S16)

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A LiveKit server token (dev key), enough to call RoomService directly. */
function lkToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({
    iss: 'devkey',
    nbf: now,
    exp: now + 600,
    video: { roomCreate: true, roomList: true, roomAdmin: true },
  });
  const sig = createHmac('sha256', 'devsecret-devsecret-devsecret-devsecret')
    .update(`${head}.${body}`)
    .digest('base64url');
  return `${head}.${body}.${sig}`;
}

export async function createRoom(name) {
  const res = await fetch(`${LK_HTTP}/twirp/livekit.RoomService/CreateRoom`, {
    method: 'POST',
    headers: { authorization: `Bearer ${lkToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, emptyTimeout: 600 }),
  });
  if (!res.ok) throw new Error(`CreateRoom ${name}: ${res.status} ${await res.text()}`);
}

export async function deleteRoom(name) {
  await fetch(`${LK_HTTP}/twirp/livekit.RoomService/DeleteRoom`, {
    method: 'POST',
    headers: { authorization: `Bearer ${lkToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ room: name }),
  }).catch(() => undefined);
}

export async function keycloakAdmin() {
  const res = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: 'admin',
      password: 'admin',
    }),
  });
  const { access_token } = await res.json();
  return (path, init = {}) =>
    fetch(`${KEYCLOAK}/admin/realms/livekit-dev${path}`, {
      ...init,
      headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' },
    });
}

export const percentile = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
};
