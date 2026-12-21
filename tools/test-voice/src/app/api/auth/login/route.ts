import { NextResponse } from 'next/server';
import { createAuthRedirect } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { encryptJson, OIDC_STATE_COOKIE } from '@/lib/session';

export async function GET() {
  const cfg = getConfig();
  if (!cfg.oidc) {
    return NextResponse.json({ error: 'Keycloak OIDC is not configured' }, { status: 400 });
  }
  const { url, codeVerifier, state, nonce } = await createAuthRedirect(cfg);
  const res = NextResponse.redirect(url);
  res.cookies.set(
    OIDC_STATE_COOKIE,
    encryptJson({ state, codeVerifier, nonce, exp: Date.now() + 10 * 60_000 }, cfg.sessionSecret),
    {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.secureCookies,
      path: '/',
      maxAge: 600,
    },
  );
  return res;
}
