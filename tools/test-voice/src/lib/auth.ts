import * as oidc from 'openid-client';
import type { AppConfig } from './config';

let cachedConfig: { key: string; cfg: oidc.Configuration } | null = null;

export async function getOidcConfig(app: AppConfig): Promise<oidc.Configuration> {
  if (!app.oidc) throw new Error('OIDC is not configured');
  const key = `${app.oidc.issuer}|${app.oidc.clientId}`;
  if (cachedConfig && cachedConfig.key === key) return cachedConfig.cfg;

  const insecure = app.oidc.issuer.startsWith('http://');
  const clientAuth = app.oidc.clientSecret
    ? oidc.ClientSecretPost(app.oidc.clientSecret)
    : oidc.None();
  const cfg = await oidc.discovery(
    new URL(app.oidc.issuer),
    app.oidc.clientId,
    undefined,
    clientAuth,
    insecure ? { execute: [oidc.allowInsecureRequests] } : undefined,
  );
  cachedConfig = { key, cfg };
  return cfg;
}

export function redirectUri(app: AppConfig): string {
  return `${app.publicUrl}/api/auth/callback`;
}

export async function createAuthRedirect(app: AppConfig) {
  const cfg = await getOidcConfig(app);
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
  const url = oidc.buildAuthorizationUrl(cfg, {
    redirect_uri: redirectUri(app),
    scope: 'openid profile email',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  return { url, codeVerifier, state, nonce };
}
