import { NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { SESSION_COOKIE } from '@/lib/session';

export function POST() {
  const cfg = getConfig();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.secureCookies,
    path: '/',
    maxAge: 0,
  });
  return res;
}
