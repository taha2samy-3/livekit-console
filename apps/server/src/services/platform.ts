import type pg from 'pg';
import type {
  ConnectionTestResult,
  PlatformConnectionDto,
  PlatformHealthDto,
  PlatformProjectDto,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { migrationsUpToDate } from '../db/migrate.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import { instantQuery } from '../prometheus/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound } from './errors.js';
import type { ProjectRegistry } from './projects.js';

/** Platform-level reads and checks for platform-admin (P1-06 UI, doc/06 §2.13). */
export class PlatformService {
  constructor(
    private readonly registry: ProjectRegistry,
    private readonly livekit: LiveKitAdapter,
    private readonly audit: AuditWriter,
    private readonly pool: pg.Pool,
  ) {}

  async connections(actor: Actor): Promise<PlatformConnectionDto[]> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.connections.list');
    const projects = await this.registry.all();
    const byId = new Map<string, PlatformConnectionDto>();
    for (const p of projects) {
      const c = p.connection;
      const hit = byId.get(c.id);
      if (hit) {
        hit.projectCount++;
        continue;
      }
      byId.set(c.id, {
        id: c.id,
        name: c.name,
        url: c.url,
        mode: c.mode as PlatformConnectionDto['mode'],
        status: c.status,
        lastWebhookAt: c.lastWebhookAt?.toISOString() ?? null,
        prometheusConfigured: Boolean(c.prometheusUrl),
        projectCount: 1,
      });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async projects(actor: Actor): Promise<PlatformProjectDto[]> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.projects.list');
    return (await this.registry.all())
      .map((p) => ({
        slug: p.slug,
        name: p.name,
        roomPrefix: p.roomPrefix,
        connection: { id: p.connection.id, name: p.connection.name },
      }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /** "Test connection": a real ListRooms and a Prometheus query, timed. Audited. */
  async testConnection(actor: Actor, id: string): Promise<ConnectionTestResult> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.connection.test', {
      type: 'connection',
      id,
    });
    const conn = (await this.registry.all()).find((p) => p.connection.id === id)?.connection;
    if (!conn) throw notFound('Connection');
    return audited(
      this.audit,
      {
        actor,
        projectId: null,
        action: 'platform.connection.test',
        target: { type: 'connection', id },
      },
      async () => {
        const started = performance.now();
        let api: ConnectionTestResult['api'];
        try {
          await this.livekit.call(() => this.livekit.rooms(conn).listRooms());
          api = { ok: true, latencyMs: Math.round(performance.now() - started) };
        } catch (err) {
          api = {
            ok: false,
            latencyMs: Math.round(performance.now() - started),
            error: err instanceof Error ? err.message : 'unreachable',
          };
        }
        const prometheus = !conn.prometheusUrl
          ? 'not-configured'
          : (await instantQuery(conn.prometheusUrl, 'nodes')) !== null
            ? 'ok'
            : 'unreachable';
        return { api, prometheus } satisfies ConnectionTestResult;
      },
    );
  }

  async health(actor: Actor): Promise<PlatformHealthDto> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.health');
    const unknown = { status: 'unknown', lastCheckedAt: null } as const;
    try {
      const upToDate = await migrationsUpToDate(this.pool);
      const { rows } = await this.pool.query<{
        value: { at: number; ok: boolean; error?: string };
      }>(`SELECT value FROM system_state WHERE key = 'deprovision.poll_status'`);
      const s = rows[0]?.value;
      const deprovisioning: PlatformHealthDto['deprovisioning'] = !s
        ? unknown
        : {
            // Polls run every minute: no result for 5 minutes means the job itself is not running.
            status: !s.ok ? 'failing' : Date.now() - s.at > 5 * 60_000 ? 'stale' : 'ok',
            lastCheckedAt: new Date(s.at).toISOString(),
            ...(s.error ? { error: s.error } : {}),
          };
      return { database: 'ok', migrations: upToDate ? 'up-to-date' : 'pending', deprovisioning };
    } catch {
      return { database: 'down', migrations: 'pending', deprovisioning: unknown };
    }
  }
}
