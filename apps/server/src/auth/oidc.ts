import * as oidc from 'openid-client';
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from '../config.js';
import { actorFromClaims, type Actor, type KeycloakClaims } from './actor.js';

export type OidcTokens = {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** epoch seconds */
  accessExpiresAt: number;
};

export const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/**
 * Keycloak OIDC: browser login (code + PKCE S256, confidential client), refresh, logout,
 * back-channel logout tokens and Bearer access tokens (MCP / service accounts).
 */
export class OidcService {
  private constructor(
    readonly config: oidc.Configuration,
    private readonly jwks: ReturnType<typeof createRemoteJWKSet>,
    private readonly cfg: Config,
  ) {}

  static async create(cfg: Config): Promise<OidcService> {
    const insecure = cfg.OIDC_ISSUER.startsWith('http://');
    const config = await oidc.discovery(
      new URL(cfg.OIDC_ISSUER),
      cfg.OIDC_CLIENT_ID,
      undefined,
      oidc.ClientSecretPost(cfg.OIDC_CLIENT_SECRET),
      insecure ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
    const jwksUri = config.serverMetadata().jwks_uri;
    if (!jwksUri) throw new Error('issuer has no jwks_uri');
    // jose caches keys and refetches on unknown kid (doc/02 §6 asks for ~10 min).
    const jwks = createRemoteJWKSet(new URL(jwksUri), {
      cacheMaxAge: 10 * 60_000,
      cooldownDuration: 30_000,
    });
    return new OidcService(config, jwks, cfg);
  }

  get redirectUri(): string {
    return new URL('/auth/callback', this.cfg.PUBLIC_URL).toString();
  }

  async startLogin() {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(this.config, {
      redirect_uri: this.redirectUri,
      scope: 'openid profile email',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { url, verifier, state, nonce };
  }

  async finishLogin(currentUrl: URL, checks: { verifier: string; state: string; nonce: string }) {
    const res = await oidc.authorizationCodeGrant(this.config, currentUrl, {
      pkceCodeVerifier: checks.verifier,
      expectedState: checks.state,
      expectedNonce: checks.nonce,
      idTokenExpected: true,
    });
    const idClaims = res.claims();
    if (!idClaims) throw new Error('no id_token');
    return {
      tokens: toTokens(res),
      idClaims: idClaims as unknown as KeycloakClaims & { sid?: string },
    };
  }

  async refresh(refreshToken: string): Promise<OidcTokens> {
    const res = await oidc.refreshTokenGrant(this.config, refreshToken);
    const t = toTokens(res);
    // Keycloak may omit a new refresh token; keep the old one.
    return { ...t, refreshToken: t.refreshToken ?? refreshToken };
  }

  endSessionUrl(idToken?: string): string {
    const params: Record<string, string> = {
      post_logout_redirect_uri: new URL('/', this.cfg.PUBLIC_URL).toString(),
      client_id: this.cfg.OIDC_CLIENT_ID,
    };
    if (idToken) params.id_token_hint = idToken;
    return oidc.buildEndSessionUrl(this.config, params).toString();
  }

  /** The browser actor is built from our own access token (it carries client roles and groups). */
  actorFromSessionTokens(tokens: OidcTokens, extra: { ip?: string; requestId?: string }): Actor {
    const claims = decodeJwt(tokens.accessToken) as JWTPayload & KeycloakClaims;
    return actorFromClaims(claims, { via: 'web', roleClientId: this.cfg.OIDC_CLIENT_ID, ...extra });
  }

  /** doc/02 §6: Bearer tokens from Keycloak for MCP and service accounts. */
  async verifyBearer(token: string, extra: { ip?: string; requestId?: string }): Promise<Actor> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: this.config.serverMetadata().issuer,
      audience: this.cfg.OIDC_API_AUDIENCE,
      clockTolerance: 5,
    });
    const claims = payload as JWTPayload & KeycloakClaims;
    const via = claims.azp === 'livekit-console-mcp' ? 'mcp' : 'service';
    return actorFromClaims(claims, { via, roleClientId: this.cfg.OIDC_CLIENT_ID, ...extra });
  }

  /** OIDC Back-Channel Logout 1.0 §2.6 validation. */
  async verifyLogoutToken(token: string): Promise<{ sub?: string; sid?: string }> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: this.config.serverMetadata().issuer,
      audience: this.cfg.OIDC_CLIENT_ID,
      clockTolerance: 5,
      maxTokenAge: '5m',
    });
    const events = payload.events as Record<string, unknown> | undefined;
    if (!events || typeof events !== 'object' || !(BACKCHANNEL_LOGOUT_EVENT in events)) {
      throw new Error('logout token without backchannel-logout event');
    }
    if ('nonce' in payload) throw new Error('logout token must not contain nonce');
    const sid = typeof payload.sid === 'string' ? payload.sid : undefined;
    if (!payload.sub && !sid) throw new Error('logout token without sub or sid');
    return { ...(payload.sub ? { sub: payload.sub } : {}), ...(sid ? { sid } : {}) };
  }
}

function toTokens(res: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers): OidcTokens {
  const expiresIn = res.expiresIn() ?? 300;
  return {
    accessToken: res.access_token,
    ...(res.refresh_token ? { refreshToken: res.refresh_token } : {}),
    ...(res.id_token ? { idToken: res.id_token } : {}),
    accessExpiresAt: Math.floor(Date.now() / 1000) + expiresIn,
  };
}
