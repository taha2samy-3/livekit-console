import {
  listViewInputSchema,
  SAVED_VIEW_SCOPES,
  type ListViewDto,
  type ListViewInput,
  type Permission,
  type SavedViewScope,
} from '@lkc/shared';
import { sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

/** Who may see a page's views: whoever may read the page (P3-09). Explorer views stay in WideEventService. */
export const VIEW_PERMISSION: Record<Exclude<SavedViewScope, 'events'>, Permission> = {
  sessions: 'rooms:read',
  audit: 'audit:read',
  egress: 'egress:read',
  recordings: 'recordings:read',
  'sip-calls': 'sip:read',
};

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

type Row = {
  id: string;
  name: string;
  query: { params?: Record<string, string> };
  created_at: Date | string;
};

function scopeOf(raw: string): Exclude<SavedViewScope, 'events'> {
  if (raw === 'events' || !(SAVED_VIEW_SCOPES as readonly string[]).includes(raw))
    throw notFound('Page');
  return raw as Exclude<SavedViewScope, 'events'>;
}

/** Saved filters for list pages, shared inside the project (P3-09, doc/06 §5). */
export class ListViewService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private tx(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async list(actor: Actor, p: ProjectContext, rawScope: string): Promise<ListViewDto[]> {
    const scope = scopeOf(rawScope);
    await assertPermission(this.audit, actor, p.id, VIEW_PERMISSION[scope], 'view.list');
    const res = await scoped(this.db, this.tx(actor, p), (tx) =>
      tx.execute<Row>(
        sql`SELECT id, name, query, created_at FROM saved_views WHERE project_id = ${p.id} AND scope = ${scope} ORDER BY name`,
      ),
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      params: r.query.params ?? {},
      createdAt: iso(r.created_at),
    }));
  }

  async save(
    actor: Actor,
    p: ProjectContext,
    rawScope: string,
    raw: ListViewInput,
  ): Promise<ListViewDto> {
    const scope = scopeOf(rawScope);
    await assertPermission(this.audit, actor, p.id, VIEW_PERMISSION[scope], 'view.create');
    const i = listViewInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'view.create',
        target: { type: `view:${scope}`, id: i.name },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.tx(actor, p), (tx) =>
            tx.execute<Row>(sql`
              INSERT INTO saved_views (project_id, scope, name, query, created_by_sub)
              VALUES (${p.id}, ${scope}, ${i.name}, ${JSON.stringify({ params: i.params })}::jsonb, ${actor.sub})
              RETURNING id, name, query, created_at`),
          );
          const r = res.rows[0]!;
          return {
            id: r.id,
            name: r.name,
            params: r.query.params ?? {},
            createdAt: iso(r.created_at),
          };
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A view with this name exists');
          throw err;
        }
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, rawScope: string, id: string): Promise<void> {
    const scope = scopeOf(rawScope);
    await assertPermission(this.audit, actor, p.id, VIEW_PERMISSION[scope], 'view.delete');
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'view.delete', target: { type: `view:${scope}`, id } },
      async () => {
        const res = await scoped(this.db, this.tx(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM saved_views WHERE project_id = ${p.id} AND scope = ${scope} AND id = ${id}::uuid`,
          ),
        );
        if (!res.rowCount) throw notFound('View');
      },
    );
  }
}
