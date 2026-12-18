/**
 * Minimal Keycloak Admin API client (client-credentials service account with view-users and
 * view-events, doc/02 §5.3). Only the calls deprovisioning needs.
 */
export type AdminEvent = {
  time: number;
  operationType: string;
  resourceType: string;
  resourcePath: string;
  representation?: string;
};

export type KeycloakAdminConfig = {
  baseUrl: string;
  realm: string;
  clientId: string;
  clientSecret: string;
};

/** Short, secret-free hint from an error response (Keycloak returns `{"error": ...}` or a WWW-Authenticate header). */
async function detail(res: Response): Promise<string> {
  if (res.status === 401 || res.status === 403) {
    // Keycloak 26.8 rejects service-account tokens that lack the `kc-admin-api` scope with a bare 401.
    return 'service account rejected: it needs view-users, view-events and the kc-admin-api client scope (doc/02 §5.3)';
  }
  const text = (await res.text().catch(() => '')).slice(0, 200);
  return `${res.headers.get('www-authenticate') ?? ''} ${text}`.trim();
}

export class KeycloakAdmin {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly cfg: KeycloakAdminConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 10_000) return this.token.value;
    const res = await this.fetchImpl(
      new URL(`/realms/${this.cfg.realm}/protocol/openid-connect/token`, this.cfg.baseUrl),
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.cfg.clientId,
          client_secret: this.cfg.clientSecret,
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) throw new Error(`Keycloak token request failed: ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async get(path: string, params?: URLSearchParams): Promise<Response> {
    const url = new URL(`/admin/realms/${this.cfg.realm}${path}`, this.cfg.baseUrl);
    if (params) url.search = params.toString();
    return this.fetchImpl(url, {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
      signal: AbortSignal.timeout(5000),
    });
  }

  /** `null` = the user no longer exists. Any other failure throws (never treated as "gone"). */
  async getUser(id: string): Promise<{ enabled: boolean } | null> {
    const res = await this.get(`/users/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Keycloak getUser failed: ${res.status} ${await detail(res)}`);
    const u = (await res.json()) as { enabled?: boolean };
    return { enabled: u.enabled !== false };
  }

  /** Admin events on users since `sinceMs`. The API filters by date only, so callers re-filter by `time`. */
  async userEvents(sinceMs: number): Promise<AdminEvent[]> {
    const p = new URLSearchParams({
      dateFrom: new Date(sinceMs).toISOString().slice(0, 10),
      max: '500',
    });
    for (const t of ['USER']) p.append('resourceTypes', t);
    for (const o of ['UPDATE', 'DELETE']) p.append('operationTypes', o);
    const res = await this.get('/admin-events', p);
    if (!res.ok)
      throw new Error(`Keycloak admin-events failed: ${res.status} ${await detail(res)}`);
    return ((await res.json()) as AdminEvent[]).filter((e) => e.time > sinceMs);
  }
}

const USER_PATH = /^users\/([0-9a-f-]{36})$/i;

/** Users that lost access in these events: deleted, or updated to `enabled: false`. */
export function deprovisionedUsers(events: AdminEvent[]): string[] {
  const out = new Set<string>();
  for (const e of events) {
    const m = USER_PATH.exec(e.resourcePath);
    if (!m || e.resourceType !== 'USER') continue;
    if (e.operationType === 'DELETE') out.add(m[1]!);
    if (e.operationType === 'UPDATE' && e.representation) {
      try {
        if ((JSON.parse(e.representation) as { enabled?: boolean }).enabled === false)
          out.add(m[1]!);
      } catch {
        /* representation is not JSON: not a disable */
      }
    }
  }
  return [...out];
}
