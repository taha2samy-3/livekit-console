import { sql } from 'drizzle-orm';
import type { AuditEntryDto, AuditQuery, ExportFormat } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { csvCell } from './sessions.js';

type Row = {
  id: string;
  at: Date;
  actor_sub: string;
  actor_name: string | null;
  via: AuditEntryDto['via'];
  action: string;
  target_type: string | null;
  target_id: string | null;
  result: AuditEntryDto['result'];
  ip: string | null;
  details: unknown;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPORT_LIMIT = 10_000;

function decodeCursor(c: string): { at: string; id: string } {
  const [at, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!at || !id || Number.isNaN(Date.parse(at)) || !UUID.test(id)) {
    throw new ServiceError('validation', 'Invalid cursor');
  }
  return { at, id };
}

const dto = (r: Row): AuditEntryDto => ({
  id: r.id,
  at: new Date(r.at).toISOString(),
  actorSub: r.actor_sub,
  actorName: r.actor_name,
  via: r.via,
  action: r.action,
  targetType: r.target_type,
  targetId: r.target_id,
  result: r.result,
  ip: r.ip,
  details: r.details ?? null,
});

/** Reading the audit log (P1-16). Writing lives in AuditWriter. Rows are filtered by RLS and project. */
export class AuditLogService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private async query(actor: Actor, p: ProjectContext, q: AuditQuery, limit: number) {
    const cur = q.cursor ? decodeCursor(q.cursor) : null;
    const conds = [sql`project_id = ${p.id}`];
    if (q.from) conds.push(sql`at >= ${q.from}::timestamptz`);
    if (q.to) conds.push(sql`at < ${q.to}::timestamptz`);
    if (q.actor)
      conds.push(
        sql`(actor_sub = ${q.actor} OR actor_name ILIKE ${'%' + q.actor.replace(/[\\%_]/g, '\\$&') + '%'})`,
      );
    if (q.action) conds.push(sql`action LIKE ${q.action.replace(/[\\%_]/g, '\\$&') + '%'}`);
    if (q.result) conds.push(sql`result = ${q.result}`);
    if (cur) conds.push(sql`(at, id) < (${cur.at}::timestamptz, ${cur.id}::uuid)`);
    const where = sql.join(conds, sql` AND `);
    const scope = { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
    const res = await scoped(this.db, scope, (tx) =>
      tx.execute<Row>(sql`
        SELECT id, at, actor_sub, actor_name, via, action, target_type, target_id, result,
               host(ip) AS ip, details
        FROM audit_log WHERE ${where} ORDER BY at DESC, id DESC LIMIT ${limit + 1}`),
    );
    return res.rows;
  }

  async list(actor: Actor, p: ProjectContext, q: AuditQuery) {
    await assertPermission(this.audit, actor, p.id, 'audit:read', 'audit.list');
    const rows = await this.query(actor, p, q, q.limit);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(dto),
      nextCursor:
        rows.length > q.limit && last
          ? Buffer.from(`${new Date(last.at).toISOString()}|${last.id}`).toString('base64url')
          : null,
    };
  }

  /** The export is itself audited: reading the audit log in bulk is a sensitive act. */
  async export(actor: Actor, p: ProjectContext, q: AuditQuery, format: ExportFormat) {
    await assertPermission(this.audit, actor, p.id, 'audit:read', 'audit.export');
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'audit.export',
        details: { format, filter: { ...q, cursor: undefined } },
      },
      async () => {
        const rows = (await this.query(actor, p, { ...q, cursor: undefined }, EXPORT_LIMIT)).slice(
          0,
          EXPORT_LIMIT,
        );
        const items = rows.map(dto);
        if (format === 'json') {
          return {
            contentType: 'application/json',
            filename: 'audit.json',
            body: JSON.stringify(items, null, 2),
          };
        }
        const head = [
          'time',
          'actor',
          'actorName',
          'via',
          'action',
          'targetType',
          'targetId',
          'result',
          'ip',
        ];
        const lines = items.map((e) =>
          [e.at, e.actorSub, e.actorName, e.via, e.action, e.targetType, e.targetId, e.result, e.ip]
            .map(csvCell)
            .join(','),
        );
        return {
          contentType: 'text/csv; charset=utf-8',
          filename: 'audit.csv',
          body: [head.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n',
        };
      },
    );
  }
}
