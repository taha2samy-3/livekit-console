import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { RecordingDto, RecordingUrlDto } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { ObjectStore } from '../storage/s3.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { toTarget, type StorageService } from './storage.js';

/** doc/06 §2.7: download and play links live 5 minutes. */
export const URL_TTL_SECONDS = 300;
/** doc/08 §5 default, overridable per project (`settings.retention.recordingsDays`). */
export { DEFAULT_RECORDING_DAYS } from '../events/webhooks.js';

type Row = {
  id: string;
  egress_id: string | null;
  room_name: string | null;
  storage_target_id: string;
  object_key: string;
  content_type: string | null;
  duration_ms: string | number | null;
  size_bytes: string | number | null;
  created_at: Date | string;
  expires_at: Date | string | null;
  legal_hold: boolean;
};

const num = (v: string | number | null) => (v === null ? null : Number(v));
const dto = (r: Row): RecordingDto => ({
  id: r.id,
  egressId: r.egress_id,
  room: r.room_name,
  storageTargetId: r.storage_target_id,
  objectKey: r.object_key,
  contentType: r.content_type,
  durationMs: num(r.duration_ms),
  sizeBytes: num(r.size_bytes),
  createdAt: new Date(r.created_at).toISOString(),
  expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
  legalHold: r.legal_hold,
});

/** P2-03: the library, playback / download links (audited) and legal hold. */
export class RecordingService {
  constructor(
    private readonly db: Db,
    private readonly storage: StorageService,
    private readonly store: ObjectStore,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async list(
    actor: Actor,
    p: ProjectContext,
    q: {
      room?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
      limit: number;
    },
  ): Promise<RecordingDto[]> {
    await assertPermission(this.audit, actor, p.id, 'recordings:read', 'recording.list');
    const conds = [sql`r.project_id = ${p.id}`, sql`r.deleted_at IS NULL`];
    if (q.room) conds.push(sql`e.room_name = ${q.room}`);
    if (q.from) conds.push(sql`r.created_at >= ${q.from}::timestamptz`);
    if (q.to) conds.push(sql`r.created_at < ${q.to}::timestamptz`);
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        SELECT r.*, e.room_name FROM recordings r LEFT JOIN egress_jobs e ON e.egress_id = r.egress_id
        WHERE ${sql.join(conds, sql` AND `)} ORDER BY r.created_at DESC LIMIT ${q.limit}`),
    );
    return res.rows.map(dto);
  }

  private async require(actor: Actor, p: ProjectContext, id: string): Promise<Row> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        SELECT r.*, e.room_name FROM recordings r LEFT JOIN egress_jobs e ON e.egress_id = r.egress_id
        WHERE r.project_id = ${p.id} AND r.id = ${id}::uuid AND r.deleted_at IS NULL`),
    );
    if (!res.rows[0]) throw notFound('Recording');
    return res.rows[0];
  }

  /** A short-lived link straight to S3. The video never passes through the Console. Audited. */
  async url(
    actor: Actor,
    p: ProjectContext,
    id: string,
    purpose: 'play' | 'download',
  ): Promise<RecordingUrlDto> {
    await assertPermission(this.audit, actor, p.id, 'recordings:read', `recording.${purpose}`, {
      type: 'recording',
      id,
    });
    const r = await this.require(actor, p, id);
    const target = await this.storage.get(actor, p, r.storage_target_id);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: `recording.${purpose}`,
        target: { type: 'recording', id },
        details: { objectKey: r.object_key, room: r.room_name },
      },
      async () => {
        const name = r.object_key.split('/').pop() ?? 'recording.mp4';
        const url = await this.store.presignGet(
          toTarget(target),
          r.object_key,
          URL_TTL_SECONDS,
          purpose === 'download' ? name : undefined,
        );
        return { url, expiresAt: new Date(Date.now() + URL_TTL_SECONDS * 1000).toISOString() };
      },
    );
  }

  async setLegalHold(
    actor: Actor,
    p: ProjectContext,
    id: string,
    legalHold: boolean,
  ): Promise<RecordingDto> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'recording.legal_hold', {
      type: 'recording',
      id,
    });
    await this.require(actor, p, id);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'recording.legal_hold',
        target: { type: 'recording', id },
        details: { legalHold },
      },
      async () => {
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`UPDATE recordings SET legal_hold = ${legalHold} WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
        return dto(await this.require(actor, p, id));
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'recordings:delete', 'recording.delete', {
      type: 'recording',
      id,
    });
    const r = await this.require(actor, p, id);
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'recording.delete',
        target: { type: 'recording', id },
        details: { objectKey: r.object_key },
      },
      async () => {
        if (r.legal_hold)
          throw new ServiceError('conflict', 'Conflict', 'The recording is on legal hold');
        const target = await this.storage.get(actor, p, r.storage_target_id);
        await this.store.delete(toTarget(target), r.object_key);
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`UPDATE recordings SET deleted_at = now() WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
      },
    );
  }
}

type ExpiredRow = {
  id: string;
  project_id: string;
  object_key: string;
  bucket: string;
  region: string;
  endpoint: string | null;
  force_path_style: boolean;
  path_prefix: string;
  credentials_ref: string;
  storage_target_id: string;
};

/**
 * Job `recordings-retention` (doc/08 §5): deletes the S3 object first, then marks the row.
 * Legal hold is never touched; a failed delete is retried on the next run.
 */
export async function runRecordingRetention(
  pool: pg.Pool,
  store: ObjectStore,
  log: Logger,
  limit = 200,
): Promise<{ deleted: number; failed: number }> {
  const { rows } = await pool.query<ExpiredRow>(
    `SELECT r.id, r.project_id, r.object_key, r.storage_target_id, t.bucket, t.region, t.endpoint,
            t.force_path_style, t.path_prefix, t.credentials_ref
     FROM recordings r JOIN storage_targets t ON t.id = r.storage_target_id
     WHERE r.deleted_at IS NULL AND r.legal_hold = false AND r.expires_at < now()
     ORDER BY r.expires_at LIMIT $1`,
    [limit],
  );
  let deleted = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await store.delete(
        {
          id: r.storage_target_id,
          bucket: r.bucket,
          region: r.region,
          endpoint: r.endpoint,
          forcePathStyle: r.force_path_style,
          pathPrefix: r.path_prefix,
          credentialsRef: r.credentials_ref,
        },
        r.object_key,
      );
      await pool.query(
        `UPDATE recordings SET deleted_at = now() WHERE id = $1 AND legal_hold = false AND deleted_at IS NULL`,
        [r.id],
      );
      deleted++;
    } catch (err) {
      failed++;
      log.warn({ err, recording: r.id }, 'recordings-retention: delete failed, will retry');
    }
  }
  if (deleted || failed) log.info({ deleted, failed }, 'recordings-retention');
  return { deleted, failed };
}
