import type { FastifyInstance } from 'fastify';
import type { Config } from '../../config.js';
import { safeEqual, safeReturnTo, type Sealer } from '../../auth/crypto.js';
import type { OidcService } from '../../auth/oidc.js';
import type { SessionStore } from '../../auth/sessions.js';
import type { AuditWriter } from '../../services/audit.js';
import { actorFromClaims } from '../../auth/actor.js';
import { SESSION_COOKIE } from '../auth-plugin.js';

const FLOW_COOKIE = 'lkc_oidc';

export type AuthRouteDeps = {
  cfg: Config;
  oidc: OidcService;
  sessions: SessionStore;
  sealer: Sealer;
  audit: AuditWriter;
};

/** Browser login with Keycloak (doc/02 §4) and back-channel logout (doc/02 §5.2 layer 1). */
export async function authRoutes(app: FastifyInstance, d: AuthRouteDeps) {
  const cookieBase = { httpOnly: true, secure: d.cfg.secureCookies, sameSite: 'lax' as const };

  app.get('/auth/login', async (req, reply) => {
    const returnTo = safeReturnTo((req.query as { returnTo?: string }).returnTo);
    const { url, verifier, state, nonce } = await d.oidc.startLogin();
    // Short-lived, encrypted: the flow state never leaves the browser in clear text.
    reply.setCookie(
      FLOW_COOKIE,
      d.sealer.sealJson({ verifier, state, nonce, returnTo }, FLOW_COOKIE),
      {
        ...cookieBase,
        path: '/auth',
        maxAge: 600,
      },
    );
    return reply.redirect(url.toString(), 302);
  });

  app.get('/auth/callback', async (req, reply) => {
    const raw = req.cookies[FLOW_COOKIE];
    reply.clearCookie(FLOW_COOKIE, { path: '/auth' });
    if (!raw) return reply.redirect('/auth/login', 302);
    let flow: { verifier: string; state: string; nonce: string; returnTo: string };
    try {
      flow = d.sealer.openJson(raw, FLOW_COOKIE);
    } catch {
      return reply.redirect('/auth/login', 302);
    }
    const current = new URL(req.url, d.cfg.PUBLIC_URL);
    let result;
    try {
      result = await d.oidc.finishLogin(current, flow);
    } catch (err) {
      req.log.warn({ err }, 'OIDC callback failed');
      return reply.status(400).type('text/plain').send('Login failed. Please try again.');
    }
    const { tokens, idClaims } = result;
    const row = await d.sessions.create({
      sub: idClaims.sub,
      ...(idClaims.sid ? { kcSid: idClaims.sid } : {}),
      tokens,
      ip: req.ip,
      ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}),
      profile: {
        ...((idClaims.name ?? idClaims.preferred_username)
          ? { name: idClaims.name ?? idClaims.preferred_username }
          : {}),
        ...(idClaims.email ? { email: idClaims.email } : {}),
      },
    });
    const actor = actorFromClaims(idClaims, {
      via: 'web',
      roleClientId: d.cfg.OIDC_CLIENT_ID,
      ip: req.ip,
      requestId: req.id,
    });
    await d.audit.write({ actor, projectId: null, action: 'auth.login', result: 'success' });
    reply.setCookie(SESSION_COOKIE, row.id, { ...cookieBase, path: '/' });
    return reply.redirect(safeReturnTo(flow.returnTo), 302);
  });

  /** POST + CSRF header: a cross-site form cannot log users out. Returns the Keycloak end-session URL. */
  app.post('/auth/logout', async (req, reply) => {
    const sid = req.cookies[SESSION_COOKIE];
    let idToken: string | undefined;
    if (sid) {
      const s = await d.sessions.load(sid);
      if (s) {
        const header = req.headers['x-csrf-token'];
        if (typeof header !== 'string' || !safeEqual(header, s.row.csrfToken))
          return reply.status(403).send({ title: 'Invalid CSRF token', status: 403 });
        idToken = s.tokens.idToken;
        await d.sessions.delete(sid);
      }
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { redirectTo: d.oidc.endSessionUrl(idToken) };
  });

  /** Keycloak → Console (server to server). Ends every matching session. */
  app.post('/auth/backchannel-logout', async (req, reply) => {
    const body = req.body as { logout_token?: string } | undefined;
    const token = body?.logout_token;
    if (!token) return reply.status(400).send({ error: 'invalid_request' });
    try {
      const { sub, sid } = await d.oidc.verifyLogoutToken(token);
      const n = await d.sessions.deleteBy({
        ...(sid ? { kcSid: sid } : {}),
        ...(sub && !sid ? { sub } : {}),
      });
      req.log.info({ sub, sid, sessions: n }, 'back-channel logout');
      return reply.header('Cache-Control', 'no-store').status(200).send();
    } catch (err) {
      req.log.warn({ err }, 'invalid logout token');
      return reply
        .header('Cache-Control', 'no-store')
        .status(400)
        .send({ error: 'invalid_request' });
    }
  });
}
