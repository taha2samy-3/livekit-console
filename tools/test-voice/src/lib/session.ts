import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { getConfig } from './config';

export const SESSION_COOKIE = 'tv_session';
export const OIDC_STATE_COOKIE = 'tv_oidc';
const TTL_MS = 8 * 60 * 60 * 1000;

export type SessionUser = {
  sub: string;
  name: string;
  email?: string;
  mode: 'keycloak' | 'guest';
  exp: number;
};

export type OidcStatePayload = {
  state: string;
  codeVerifier: string;
  exp: number;
};

function keyFromSecret(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptJson<T>(data: T, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFromSecret(secret), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

export function decryptJson<T>(token: string, secret: string): T | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 28) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const enc = raw.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', keyFromSecret(secret), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(plain) as T;
  } catch {
    return null;
  }
}

export async function readSession(): Promise<SessionUser | null> {
  try {
    const cfg = getConfig();
    const store = await cookies();
    const raw = store.get(SESSION_COOKIE)?.value;
    if (!raw) return null;
    const user = decryptJson<SessionUser>(raw, cfg.sessionSecret);
    if (!user || user.exp < Date.now()) return null;
    return user;
  } catch {
    return null;
  }
}

export function makeSessionValue(
  user: Omit<SessionUser, 'exp'>,
  secret: string,
): { value: string; maxAge: number } {
  const payload: SessionUser = { ...user, exp: Date.now() + TTL_MS };
  return { value: encryptJson(payload, secret), maxAge: Math.floor(TTL_MS / 1000) };
}
