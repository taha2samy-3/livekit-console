import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Logger } from 'pino';
import {
  platformTelemetrySchema,
  projectSettingsSchema,
  projectTelemetrySchema,
  reexportSchema,
  type ExportStatusDto,
  type PlatformTelemetry,
  type ProjectSettings,
  type ProjectSettingsInput,
  type ProjectTelemetry,
} from '@lkc/shared';
import { systemActor, type Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import type { EgressService } from './egress.js';
import { fromLiveKitRoom } from './roomScope.js';

/** Keys whose values differ, as dotted paths (audit diff, doc/06 §2.15). Values are not logged. */
export function diffKeys(a: unknown, b: unknown, path = ''): string[] {
  if (
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) =>
      diffKeys(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        path ? `${path}.${k}` : k,
      ),
    );
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [path];
}

/** Stored settings may be partial or from an older version: defaults fill the gaps. */
export function readSettings(raw: unknown): ProjectSettings {
  const r = projectSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : projectSettingsSchema.parse({});
}

export class SettingsService {
  constructor(
    private readonly db: Db,
    private readonly system: pg.Pool,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private async load(actor: Actor, p: ProjectContext): Promise<ProjectSettings> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ settings: unknown }>(
        sql`SELECT settings FROM project_settings WHERE project_id = ${p.id}`,
      ),
    );
    return readSettings(res.rows[0]?.settings);
  }

  private async save(actor: Actor, p: ProjectContext, s: ProjectSettings) {
    await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute(sql`
        INSERT INTO project_settings (project_id, settings) VALUES (${p.id}, ${JSON.stringify(s)}::jsonb)
        ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`),
    );
  }

  async get(actor: Actor, p: ProjectContext): Promise<ProjectSettings> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'settings.get');
    return this.load(actor, p);
  }

  /** Whole-document PUT. The telemetry section keeps its own permission (telemetry:settings). */
  async put(actor: Actor, p: ProjectContext, raw: ProjectSettingsInput): Promise<ProjectSettings> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'settings.update');
    const next = projectSettingsSchema.parse(raw);
    const prev = await this.load(actor, p);
    if (diffKeys(prev.telemetry, next.telemetry).length)
      await assertPermission(this.audit, actor, p.id, 'telemetry:settings', 'settings.update');
    if (next.recording.storageTargetId) {
      const t = await scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute(
          sql`SELECT 1 FROM storage_targets WHERE project_id = ${p.id} AND id = ${next.recording.storageTargetId}::uuid`,
        ),
      );
      if (!t.rowCount)
        throw new ServiceError('validation', 'Invalid request', 'Unknown storage target');
    }
    const changed = diffKeys(prev, next);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'settings.update',
        target: { type: 'project', id: p.slug },
        details: { changed },
      },
      async () => {
        await this.save(actor, p, next);
        return next;
      },
    );
  }

  // ───── Telemetry (doc/12 §3.6) ─────

  async projectTelemetry(actor: Actor, p: ProjectContext): Promise<ProjectTelemetry> {
    await assertPermission(this.audit, actor, p.id, 'telemetry:settings', 'telemetry.get');
    return (await this.load(actor, p)).telemetry;
  }

  async setProjectTelemetry(
    actor: Actor,
    p: ProjectContext,
    raw: unknown,
  ): Promise<ProjectTelemetry> {
    await assertPermission(this.audit, actor, p.id, 'telemetry:settings', 'telemetry.update');
    const t = projectTelemetrySchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'telemetry.update',
        target: { type: 'project', id: p.slug },
        details: t,
      },
      async () => {
        const s = await this.load(actor, p);
        await this.save(actor, p, { ...s, telemetry: t });
        return t;
      },
    );
  }

  private requireAdmin(actor: Actor, action: string) {
    return assertPermission(this.audit, actor, null, 'platform:admin', action);
  }

  async platformTelemetry(actor: Actor): Promise<PlatformTelemetry> {
    await this.requireAdmin(actor, 'telemetry.platform.get');
    return loadPlatformTelemetry(this.system);
  }

  async setPlatformTelemetry(actor: Actor, raw: unknown): Promise<PlatformTelemetry> {
    await this.requireAdmin(actor, 'telemetry.platform.update');
    const t = platformTelemetrySchema.parse(raw);
    if (t.enabled && !t.endpoint)
      throw new ServiceError('validation', 'Invalid request', 'An endpoint is required');
    return audited(
      this.audit,
      {
        actor,
        projectId: null,
        action: 'telemetry.platform.update',
        target: { type: 'platform', id: 'telemetry' },
        details: { ...t },
      },
      async () => {
        await this.system.query(
          `INSERT INTO telemetry_settings (scope, settings) VALUES ('platform', $1)
           ON CONFLICT (scope) DO UPDATE SET settings = EXCLUDED.settings`,
          [JSON.stringify(t)],
        );
        return t;
      },
    );
  }

  async exportStatus(actor: Actor): Promise<ExportStatusDto[]> {
    await this.requireAdmin(actor, 'telemetry.status');
    const { rows } = await this.system.query<{
      project_id: string;
      stream: string;
      cursor_ts: Date;
      last_success_at: Date | null;
      last_error: string | null;
      failures: number;
    }>(`SELECT * FROM otel_export_cursors ORDER BY project_id, stream`);
    return rows.map((r) => ({
      stream: r.stream,
      projectId: r.project_id,
      lastSuccessAt: r.last_success_at?.toISOString() ?? null,
      lastError: r.last_error,
      failures: r.failures,
      lagSeconds: Math.round((Date.now() - new Date(r.cursor_ts).getTime()) / 1000),
    }));
  }

  /** Moves one project's cursors back; the job re-sends from there (deterministic ids → no dupes downstream). */
  async reexport(actor: Actor, p: ProjectContext, raw: unknown): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'telemetry:settings', 'telemetry.reexport');
    const { from } = reexportSchema.parse(raw);
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'telemetry.reexport',
        target: { type: 'project', id: p.slug },
        details: { from },
      },
      async () => {
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(sql`
            INSERT INTO otel_export_cursors (project_id, stream, cursor_ts)
            SELECT ${p.id}::uuid, s, ${from}::timestamptz
            FROM unnest(ARRAY['room_spans', 'wide_events', 'webhook_events', 'audit']) s
            ON CONFLICT (project_id, stream) DO UPDATE SET cursor_ts = EXCLUDED.cursor_ts, cursor_id = '', failures = 0`),
        );
      },
    );
  }
}

export async function loadPlatformTelemetry(
  pool: Pick<pg.Pool, 'query'>,
): Promise<PlatformTelemetry> {
  const { rows } = await pool.query<{ settings: unknown }>(
    `SELECT settings FROM telemetry_settings WHERE scope = 'platform'`,
  );
  const r = platformTelemetrySchema.safeParse(rows[0]?.settings ?? {});
  return r.success ? r.data : platformTelemetrySchema.parse({});
}

/**
 * Auto-recording (IMP-029, off by default): on room_started, if the project turned it on, start
 * a room-composite egress to the chosen target as the system actor (audited as such).
 */
export function autoRecordHook(pool: pg.Pool, egress: EgressService, log: Logger) {
  return async (project: ProjectContext, fullRoom: string) => {
    const shortRoom = fromLiveKitRoom(project, fullRoom);
    if (!shortRoom) return;
    const { rows } = await pool.query<{ settings: unknown }>(
      `SELECT settings FROM project_settings WHERE project_id = $1`,
      [project.id],
    );
    const s = readSettings(rows[0]?.settings);
    if (!s.recording.autoRecord || !s.recording.storageTargetId) return;
    const eg = await egress.start(systemActor('auto-record'), project, {
      type: 'room_composite',
      room: shortRoom,
      output: { storageTargetId: s.recording.storageTargetId, streamUrls: [] },
      ...(s.recording.presetId ? { presetId: s.recording.presetId } : {}),
    });
    log.info(
      { project: project.slug, room: shortRoom, egressId: eg.egressId },
      'auto-record started',
    );
  };
}

/** A project's settings for system code (jobs, MCP gate) that runs before any permission check. */
export async function loadProjectSettings(
  pool: Pick<pg.Pool, 'query'>,
  projectId: string,
): Promise<ProjectSettings> {
  const { rows } = await pool.query<{ settings: unknown }>(
    `SELECT settings FROM project_settings WHERE project_id = $1`,
    [projectId],
  );
  return readSettings(rows[0]?.settings);
}
