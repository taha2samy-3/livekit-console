import { sql } from 'drizzle-orm';
import {
  storageTargetInputSchema,
  type StorageTargetDto,
  type StorageTargetInput,
  type StorageTestResult,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { ObjectStore, StorageTarget } from '../storage/s3.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

type Row = {
  id: string;
  name: string;
  bucket: string;
  region: string;
  endpoint: string | null;
  force_path_style: boolean;
  path_prefix: string;
  credentials_ref: string;
  created_at: Date | string;
};

const dto = (r: Row): StorageTargetDto => ({
  id: r.id,
  name: r.name,
  bucket: r.bucket,
  region: r.region,
  endpoint: r.endpoint,
  forcePathStyle: r.force_path_style,
  pathPrefix: r.path_prefix,
  credentialsRef: r.credentials_ref,
  createdAt: new Date(r.created_at).toISOString(),
});

export const toTarget = (d: StorageTargetDto): StorageTarget => ({
  id: d.id,
  bucket: d.bucket,
  region: d.region,
  endpoint: d.endpoint,
  forcePathStyle: d.forcePathStyle,
  pathPrefix: d.pathPrefix,
  credentialsRef: d.credentialsRef,
});

/**
 * P2-01 storage targets. Optional per project (IMP-029): without one, recording is simply off.
 * The DB keeps only a Secret name (R5); keys are resolved when S3 is called.
 */
export class StorageService {
  constructor(
    private readonly db: Db,
    private readonly store: ObjectStore,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  /** Names only matter to people who see egress and recordings (egress:read covers both). */
  async list(actor: Actor, p: ProjectContext): Promise<StorageTargetDto[]> {
    await assertPermission(this.audit, actor, p.id, 'egress:read', 'storage.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`SELECT * FROM storage_targets WHERE project_id = ${p.id} ORDER BY name`),
    );
    return res.rows.map(dto);
  }

  /** Internal: services resolve a target by id, always within the project. */
  async get(actor: Actor, p: ProjectContext, id: string): Promise<StorageTargetDto> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(
        sql`SELECT * FROM storage_targets WHERE project_id = ${p.id} AND id = ${id}::uuid`,
      ),
    );
    const row = res.rows[0];
    if (!row) throw notFound('Storage target');
    return dto(row);
  }

  async create(
    actor: Actor,
    p: ProjectContext,
    raw: StorageTargetInput,
  ): Promise<StorageTargetDto> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'storage.create');
    const input = storageTargetInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'storage.create',
        target: { type: 'storage', id: input.name },
        details: { ...input },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<Row>(sql`
              INSERT INTO storage_targets
                (project_id, name, bucket, region, endpoint, force_path_style, path_prefix, credentials_ref, created_by_sub)
              VALUES (${p.id}, ${input.name}, ${input.bucket}, ${input.region}, ${input.endpoint ?? null},
                      ${input.forcePathStyle}, ${input.pathPrefix}, ${input.credentialsRef}, ${actor.sub})
              RETURNING *`),
          );
          return dto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError(
              'conflict',
              'Conflict',
              'A storage target with this name exists',
            );
          throw err;
        }
      },
    );
  }

  /** Whole-object update. Recordings keep pointing at the same target id. */
  async update(
    actor: Actor,
    p: ProjectContext,
    id: string,
    raw: StorageTargetInput,
  ): Promise<StorageTargetDto> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'storage.update', {
      type: 'storage',
      id,
    });
    const input = storageTargetInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'storage.update',
        target: { type: 'storage', id },
        details: { ...input },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<Row>(sql`
              UPDATE storage_targets SET name = ${input.name}, bucket = ${input.bucket}, region = ${input.region},
                endpoint = ${input.endpoint ?? null}, force_path_style = ${input.forcePathStyle},
                path_prefix = ${input.pathPrefix}, credentials_ref = ${input.credentialsRef}
              WHERE project_id = ${p.id} AND id = ${id}::uuid RETURNING *`),
          );
          if (!res.rows[0]) throw notFound('Storage target');
          return dto(res.rows[0]);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError(
              'conflict',
              'Conflict',
              'A storage target with this name exists',
            );
          throw err;
        }
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'storage.delete', {
      type: 'storage',
      id,
    });
    const t = await this.get(actor, p, id);
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'storage.delete',
        target: { type: 'storage', id },
        details: { name: t.name },
      },
      async () => {
        const used = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute<{ n: string }>(
            sql`SELECT count(*) AS n FROM recordings WHERE storage_target_id = ${id}::uuid`,
          ),
        );
        if (Number(used.rows[0]?.n ?? 0) > 0)
          throw new ServiceError(
            'conflict',
            'Conflict',
            'Recordings (including deleted ones kept for history) still reference this target',
          );
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM storage_targets WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
      },
    );
  }

  /** Put + delete a test object. Errors are returned (not thrown) so the UI can show them. */
  async test(actor: Actor, p: ProjectContext, id: string): Promise<StorageTestResult> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'storage.test', {
      type: 'storage',
      id,
    });
    const t = await this.get(actor, p, id);
    try {
      await this.store.test(toTarget(t));
      await this.audit.write({
        actor,
        projectId: p.id,
        action: 'storage.test',
        targetType: 'storage',
        targetId: id,
        result: 'success',
      });
      return { ok: true };
    } catch (err) {
      const error = (err as Error).message.slice(0, 300);
      await this.audit.write({
        actor,
        projectId: p.id,
        action: 'storage.test',
        targetType: 'storage',
        targetId: id,
        result: 'error',
        details: { error },
      });
      return { ok: false, error };
    }
  }
}
