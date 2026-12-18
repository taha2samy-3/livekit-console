import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Permission } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { safeEqual } from '../auth/crypto.js';
import type { OidcTokens } from '../auth/oidc.js';
import type { LoadedSession, SessionStore } from '../auth/sessions.js';
import { ServiceError } from '../services/errors.js';

export const SESSION_COOKIE = 'lkc_session';
const REFRESH_SKEW_S = 60;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What the auth layer needs from OIDC; the real OidcService implements it, tests stub it. */
export type OidcPort = {
  refresh(refreshToken: string): Promise<OidcTokens>;
  actorFromSessionTokens(tokens: OidcTokens, extra: { ip?: string; requestId?: string }): Actor;
  verifyBearer(token: string, extra: { ip?: string; requestId?: string }): Promise<Actor>;
};

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
    authSession: LoadedSession | null;
  }
  interface FastifyContextConfig {
    /** Documents the permission a route needs; used by the generated permission-matrix test. */
    permission?: Permission | 'authenticated' | 'platform-admin';
  }
}

export type AuthPluginOpts = { oidc: OidcPort; sessions: SessionStore };

/**
 * Auth Layer (doc/01 §2.2): resolves the actor from the session cookie or a Bearer token,
 * refreshes tokens close to expiry, and enforces CSRF on cookie-authenticated mutations.
 * Applies to /api/*. It never talks to LiveKit.
 */
export const authPlugin = fp<AuthPluginOpts>(async (app: FastifyInstance, opts) => {
  app.decorateRequest('actor', null);
  app.decorateRequest('authSession', null);

  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/api/')) return;
    const extra = { ip: req.ip, requestId: req.id };

    const authz = req.headers.authorization;
    if (authz?.startsWith('Bearer ')) {
      try {
        req.actor = await opts.oidc.verifyBearer(authz.slice(7).trim(), extra);
      } catch (err) {
        req.log.debug({ err }, 'bearer rejected');
        throw new ServiceError(
          'unauthenticated',
          'Authentication required',
          'Invalid bearer token',
        );
      }
      return; // no CSRF for Bearer: browsers do not attach it automatically
    }

    const sid = req.cookies[SESSION_COOKIE];
    const loaded = sid ? await opts.sessions.load(sid) : null;
    if (!loaded) {
      if (sid) reply.clearCookie(SESSION_COOKIE, { path: '/' });
      throw new ServiceError('unauthenticated', 'Authentication required', 'No valid session');
    }

    // Refresh when the access token has < 60 s left (doc/02 §4). Failure = logged out (deprovisioning layer 2).
    let tokens = loaded.tokens;
    if (tokens.accessExpiresAt - Math.floor(Date.now() / 1000) < REFRESH_SKEW_S) {
      if (!tokens.refreshToken) {
        await opts.sessions.delete(loaded.row.id);
        throw new ServiceError('unauthenticated', 'Authentication required', 'Session expired');
      }
      try {
        tokens = await opts.oidc.refresh(tokens.refreshToken);
        await opts.sessions.updateTokens(loaded.row.id, tokens);
      } catch (err) {
        req.log.info({ err, sub: loaded.row.sub }, 'token refresh failed; ending session');
        await opts.sessions.delete(loaded.row.id);
        reply.clearCookie(SESSION_COOKIE, { path: '/' });
        throw new ServiceError('unauthenticated', 'Authentication required', 'Session expired');
      }
    } else {
      await opts.sessions.touch(loaded.row);
    }

    if (MUTATING.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, loaded.row.csrfToken)) {
        throw new ServiceError(
          'permission-denied',
          'Permission denied',
          'Missing or invalid CSRF token',
        );
      }
    }

    req.authSession = { row: loaded.row, tokens };
    req.actor = opts.oidc.actorFromSessionTokens(tokens, extra);
  });
});

export function requireActor(req: FastifyRequest): Actor {
  if (!req.actor) throw new ServiceError('unauthenticated', 'Authentication required');
  return req.actor;
}
