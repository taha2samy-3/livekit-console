import { NextRequest, NextResponse } from 'next/server';
import * as oidc from 'openid-client';
import { getOidcConfig, redirectUri } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { decryptJson, makeSessionValue, OIDC_STATE_COOKIE, SESSION_COOKIE } from '@/lib/session';

type StoredState = { state: string; codeVerifier: string; nonce: string; exp: number };

export async function GET(req: NextRequest) {
  const cfg = getConfig();
  if (!cfg.oidc) {
    return NextResponse.redirect(new URL('/?error=oidc_disabled', cfg.publicUrl));
  }
  const raw = req.cookies.get(OIDC_STATE_COOKIE)?.value;
  const stored = raw ? decryptJson<StoredState>(raw, cfg.sessionSecret) : null;
  if (!stored || stored.exp < Date.now()) {
    return NextResponse.redirect(new URL('/?error=invalid_state', cfg.publicUrl));
  }

  try {
    const oidcCfg = await getOidcConfig(cfg);
    const currentUrl = new URL(req.nextUrl.search, redirectUri(cfg));
    const tokens = await oidc.authorizationCodeGrant(oidcCfg, currentUrl, {
      pkceCodeVerifier: stored.codeVerifier,
      expectedState: stored.state,
      expectedNonce: stored.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub) throw new Error('missing sub claim');

    const name =
      (typeof claims.name === 'string' && claims.name) ||
      (typeof claims.preferred_username === 'string' && claims.preferred_username) ||
      claims.sub;
    const email = typeof claims.email === 'string' ? claims.email : undefined;

    const sess = makeSessionValue(
      { sub: claims.sub, name, ...(email ? { email } : {}), mode: 'keycloak' },
      cfg.sessionSecret,
    );
    const res = NextResponse.redirect(new URL('/', cfg.publicUrl));
    res.cookies.set(SESSION_COOKIE, sess.value, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.secureCookies,
      path: '/',
      maxAge: sess.maxAge,
    });
    res.cookies.delete(OIDC_STATE_COOKIE);
    return res;
  } catch (err) {
    console.error('OIDC callback failed:', err);
    const res = NextResponse.redirect(new URL('/?error=auth_failed', cfg.publicUrl));
    res.cookies.delete(OIDC_STATE_COOKIE);
    return res;
  }
}
