/** Platform-admin views (doc/06 §2.13). Never carries secrets: only names/references. */
export type PlatformConnectionDto = {
  id: string;
  name: string;
  url: string;
  mode: 'shared' | 'dedicated';
  status: string;
  lastWebhookAt: string | null;
  prometheusConfigured: boolean;
  projectCount: number;
};

export type PlatformProjectDto = {
  slug: string;
  name: string;
  roomPrefix: string;
  connection: { id: string; name: string };
};

export type ConnectionTestResult = {
  api: { ok: boolean; latencyMs: number; error?: string };
  prometheus: 'ok' | 'unreachable' | 'not-configured';
};

export type DeprovisioningStatus = 'ok' | 'failing' | 'stale' | 'unknown';

export type PlatformHealthDto = {
  database: 'ok' | 'down';
  migrations: 'up-to-date' | 'pending';
  /** Keycloak admin-events polling (doc/02 §5): `unknown` = never ran (jobs off or not started). */
  deprovisioning: { status: DeprovisioningStatus; lastCheckedAt: string | null; error?: string };
};
