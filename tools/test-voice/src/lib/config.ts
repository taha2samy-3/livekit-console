/**
 * Runtime configuration for the test voice app (all secrets come from env / K8s Secret).
 * Uses Keycloak `sub` as the LiveKit participant identity so Console deprovisioning works (doc/02 §5.4).
 */
export type AppConfig = {
  publicUrl: string;
  sessionSecret: string;
  secureCookies: boolean;
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  roomPrefix: string;
  defaultRoom: string;
  tokenTtlSeconds: number;
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
  };
  allowGuestLogin: boolean;
};

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

export function getConfig(): AppConfig {
  const publicUrl = (process.env.PUBLIC_URL?.trim() || 'http://localhost:3100').replace(/\/+$/, '');
  const issuer = process.env.OIDC_ISSUER?.trim();
  const clientId = process.env.OIDC_CLIENT_ID?.trim();
  const allowGuestLogin =
    process.env.ALLOW_GUEST_LOGIN === 'true' || process.env.ALLOW_GUEST_LOGIN === '1';

  return {
    publicUrl,
    sessionSecret: required('SESSION_SECRET'),
    secureCookies: publicUrl.startsWith('https://'),
    livekitUrl: required('LIVEKIT_URL'),
    livekitApiKey: required('LIVEKIT_API_KEY'),
    livekitApiSecret: required('LIVEKIT_API_SECRET'),
    roomPrefix: process.env.ROOM_PREFIX?.trim() || '',
    defaultRoom: process.env.DEFAULT_ROOM?.trim() || 'voice-test',
    tokenTtlSeconds: Number(process.env.TOKEN_TTL_SECONDS || 3600),
    ...(issuer && clientId
      ? {
          oidc: {
            issuer,
            clientId,
            ...(process.env.OIDC_CLIENT_SECRET?.trim()
              ? { clientSecret: process.env.OIDC_CLIENT_SECRET.trim() }
              : {}),
          },
        }
      : {}),
    allowGuestLogin,
  };
}
