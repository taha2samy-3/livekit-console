import { instruments, withSpan } from '../telemetry/index.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AccessToken,
  AgentDispatchClient,
  EgressClient,
  IngressClient,
  RoomServiceClient,
  ServerError,
  SipClient,
  WebhookReceiver,
  type VideoGrant,
} from 'livekit-server-sdk';
import { ServiceError } from '../services/errors.js';

export type ConnectionCredentials = {
  id: string;
  url: string;
  apiKey: string;
  apiSecretRef: string;
};

/**
 * Resolves a secret reference (R5: the DB stores names, never values): first a file under
 * SECRETS_DIR (a mounted K8s Secret), then an environment variable of the same name.
 */
export function resolveSecret(
  ref: string,
  env: NodeJS.ProcessEnv = process.env,
  secretsDir?: string,
): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(ref)) throw new Error(`invalid secret ref "${ref}"`);
  if (secretsDir) {
    try {
      return readFileSync(path.join(secretsDir, ref), 'utf8').trim();
    } catch {
      /* fall through to env */
    }
  }
  const v = env[ref];
  if (!v) throw new Error(`secret "${ref}" not found in SECRETS_DIR or environment`);
  return v;
}

/** Twirp/HTTP errors from LiveKit → one error vocabulary for the Service Layer. */
export function normalizeLiveKitError(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  if (err instanceof ServerError) {
    if (err.status === 404 || err.code === 'not_found') {
      return new ServiceError('not-found', 'Not found', err.message);
    }
    if (err.status === 409 || err.code === 'already_exists') {
      return new ServiceError('conflict', 'Conflict', err.message);
    }
    if (err.status >= 500 || err.code === 'unavailable') {
      return new ServiceError('livekit-unavailable', 'LiveKit unavailable', err.message);
    }
    return new ServiceError('livekit-rejected', 'LiveKit rejected the request', err.message);
  }
  // fetch failures, DNS, timeouts …
  return new ServiceError(
    'livekit-unavailable',
    'LiveKit unavailable',
    (err as Error)?.message ?? String(err),
  );
}

type Clients = {
  room: RoomServiceClient;
  egress: EgressClient;
  ingress: IngressClient;
  sip: SipClient;
  agents: AgentDispatchClient;
  webhook: WebhookReceiver;
};

/** One set of SDK clients per connection, cached. No permission logic here (doc/01 §2.2). */
export class LiveKitAdapter {
  private readonly clients = new Map<string, Clients & { key: string }>();

  constructor(private readonly secretsDir?: string) {}

  private get(conn: ConnectionCredentials): Clients {
    const key = `${conn.url}|${conn.apiKey}|${conn.apiSecretRef}`;
    const hit = this.clients.get(conn.id);
    if (hit && hit.key === key) return hit;
    const secret = resolveSecret(conn.apiSecretRef, process.env, this.secretsDir);
    const c = {
      key,
      room: new RoomServiceClient(conn.url, conn.apiKey, secret, { requestTimeout: 10 }),
      egress: new EgressClient(conn.url, conn.apiKey, secret, { requestTimeout: 10 }),
      ingress: new IngressClient(conn.url, conn.apiKey, secret, { requestTimeout: 10 }),
      sip: new SipClient(conn.url, conn.apiKey, secret, { requestTimeout: 10 }),
      agents: new AgentDispatchClient(conn.url, conn.apiKey, secret, { requestTimeout: 10 }),
      webhook: new WebhookReceiver(conn.apiKey, secret),
    };
    this.clients.set(conn.id, c);
    return c;
  }

  rooms(conn: ConnectionCredentials): RoomServiceClient {
    return this.get(conn).room;
  }

  egress(conn: ConnectionCredentials): EgressClient {
    return this.get(conn).egress;
  }

  ingress(conn: ConnectionCredentials): IngressClient {
    return this.get(conn).ingress;
  }

  sip(conn: ConnectionCredentials): SipClient {
    return this.get(conn).sip;
  }

  agentDispatch(conn: ConnectionCredentials): AgentDispatchClient {
    return this.get(conn).agents;
  }

  /** Signs a participant token with the connection's key (the secret never leaves the server). */
  async participantToken(
    conn: ConnectionCredentials,
    opts: {
      identity: string;
      name?: string;
      metadata?: string;
      ttlSeconds: number;
      grant: VideoGrant;
    },
  ): Promise<string> {
    const secret = resolveSecret(conn.apiSecretRef, process.env, this.secretsDir);
    const at = new AccessToken(conn.apiKey, secret, {
      identity: opts.identity,
      ttl: opts.ttlSeconds,
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
    });
    at.addGrant(opts.grant);
    return at.toJwt();
  }

  webhookReceiver(conn: ConnectionCredentials): WebhookReceiver {
    return this.get(conn).webhook;
  }

  /** Wraps an SDK call so callers only ever see ServiceError. */
  async call<T>(fn: () => Promise<T>): Promise<T> {
    const started = performance.now();
    let outcome = 'ok';
    try {
      return await withSpan('livekit.api', { 'rpc.system': 'livekit' }, fn);
    } catch (err) {
      const normalized = normalizeLiveKitError(err);
      outcome = normalized.kind;
      throw normalized;
    } finally {
      const attrs = { outcome };
      instruments.lkCalls.add(1, attrs);
      instruments.lkDuration.record((performance.now() - started) / 1000, attrs);
    }
  }
}
