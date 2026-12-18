import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  ROLE: z.enum(['api', 'jobs', 'migrate']).default('api'),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_URL: z.url(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  NODE_ENV: z.string().default('development'),

  DATABASE_URL: z.string().min(1),
  DATABASE_URL_JOBS: z.string().min(1),
  DATABASE_URL_MIGRATE: z.string().optional(),

  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string().default('livekit-console'),
  OIDC_CLIENT_SECRET: z.string().min(1),
  OIDC_API_AUDIENCE: z.string().default('livekit-console-api'),

  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  KEYCLOAK_ADMIN_URL: z.url().optional(),
  KEYCLOAK_REALM: z.string().optional(),
  KEYCLOAK_ADMIN_CLIENT_ID: z.string().optional(),
  KEYCLOAK_ADMIN_CLIENT_SECRET: z.string().optional(),

  /** 32 bytes, base64. Encrypts the OIDC tokens stored in auth_sessions. */
  SESSION_ENC_KEY: z
    .string()
    .refine(
      (v) => Buffer.from(v, 'base64').length === 32,
      'SESSION_ENC_KEY must be 32 bytes base64',
    ),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(12),

  CONNECTIONS_BOOTSTRAP: z.string().optional(),
  /** Directory of secret files (K8s Secret mount). A secret ref is looked up here, then in env. */
  SECRETS_DIR: z.string().optional(),
  /** HMAC key for hashed PII in the OTel export (IMP-044). Falls back to SESSION_ENC_KEY. */
  OTEL_PII_KEY: z.string().min(16).optional(),
  /** `deployment.environment.name` on exported LiveKit telemetry. */
  DEPLOYMENT_ENVIRONMENT: z.string().default('production'),

  MCP_ENABLED: bool.default(false),
  MCP_WRITE_ENABLED: bool.default(false),

  /** Alert e-mail (doc/12 §5): smtp(s)://user:pass@host:port. Unset = e-mail channels fail with a clear error. */
  SMTP_URL: z.string().optional(),
  ALERTS_EMAIL_FROM: z.string().default('livekit-console@localhost'),
  /** P3-07: HMAC key shared with the Keycloak event listener SPI. Unset = the endpoint is off. */
  KEYCLOAK_EVENTS_SECRET: z.string().min(32).optional(),
  /** P3-08: MoveParticipant / ForwardParticipant and PerformRpc, after testing on your LiveKit version. */
  FEATURE_PARTICIPANT_MOVE: bool.default(false),
  FEATURE_PARTICIPANT_RPC: bool.default(false),
});

export type Config = z.infer<typeof envSchema> & { secureCookies: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return { ...parsed.data, secureCookies: parsed.data.PUBLIC_URL.startsWith('https://') };
}
