import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { makeSessionValue, SESSION_COOKIE } from '@/lib/session';

/**
 * Optional local/cluster guest sign-in when ALLOW_GUEST_LOGIN=true.
 * Disabled by default so Keycloak OIDC is used in shared clusters.
 */
export async function POST(req: NextRequest) {
  const cfg = getConfig();
  if (!cfg.allowGuestLogin) {
    return NextResponse.json({ error: 'Guest login is disabled' }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { name?: string };
  const name = (body.name ?? '').trim().slice(0, 64);
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 });

  const sess = makeSessionValue(
    { sub: `guest-${randomUUID()}`, name, mode: 'guest' },
    cfg.sessionSecret,
  );
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, sess.value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.secureCookies,
    path: '/',
    maxAge: sess.maxAge,
  });
  return res;
}
