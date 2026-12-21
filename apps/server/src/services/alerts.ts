import {
  ALERT_DEFAULTS,
  alertRuleInputSchema,
  type AlertEventDto,
  type AlertKind,
  type AlertRuleDto,
  type AlertRuleInput,
} from '@lkc/shared';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import { notifyChannels, type Notifier } from './notify.js';
import type { ProjectContext, ProjectRegistry } from './projects.js';

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

type RuleRow = {
  id: string;
  project_id: string;
  name: string;
  kind: AlertKind;
  enabled: boolean;
  threshold: number;
  window_minutes: number;
  channel_ids: string[];
  state: 'ok' | 'firing';
  last_value: number | null;
  last_eval_at: Date | string | null;
  last_change_at: Date | string | null;
};

const dto = (r: RuleRow): AlertRuleDto => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  enabled: r.enabled,
  threshold: r.threshold,
  windowMinutes: r.window_minutes,
  channelIds: r.channel_ids,
  state: r.state,
  lastValue: r.last_value,
  lastEvalAt: r.last_eval_at ? iso(r.last_eval_at) : null,
  lastChangeAt: r.last_change_at ? iso(r.last_change_at) : null,
});

/** End reasons that count as a failed SIP call (IMP-069). */
const SIP_FAILED = `(end_reason = 'aborted' OR end_reason ~* '(fail|error|busy|reject|unavailable|timeout)')`;

/**
 * The value of one alert kind for one project, from the Console's own tables (doc/12 §5: in-console
 * alerts are for what has no metric). `null` = not applicable now (e.g. stalled with no live room).
 */
export async function alertValue(
  pool: Pick<pg.Pool, 'query'>,
  kind: AlertKind,
  projectId: string,
  windowMinutes: number,
): Promise<number | null> {
  const q = async (text: string, params: unknown[] = [projectId, windowMinutes]) =>
    (await pool.query<{ v: number | string | null }>(text, params)).rows[0]?.v ?? null;
  const num = (v: number | string | null) => (v === null ? null : Number(v));
  switch (kind) {
    case 'webhooks_stalled':
      // Minutes since the last webhook, only while the project has a live room.
      return num(
        await q(
          `SELECT CASE WHEN EXISTS (SELECT 1 FROM room_sessions WHERE project_id = $1 AND ended_at IS NULL)
             THEN extract(epoch FROM now() - coalesce(
               (SELECT max(received_at) FROM webhook_events WHERE project_id = $1 AND received_at > now() - interval '7 days'),
               now() - interval '7 days')) / 60 END AS v`,
          [projectId],
        ),
      );
    case 'egress_failures':
      return num(
        await q(
          `SELECT count(*) AS v FROM egress_jobs WHERE project_id = $1
             AND status IN ('EGRESS_FAILED', 'EGRESS_ABORTED')
             AND coalesce(ended_at, updated_at) > now() - make_interval(mins => $2)`,
        ),
      );
    case 'sip_failure_rate':
      return num(
        await q(
          `SELECT CASE WHEN count(*) = 0 THEN 0
             ELSE 100.0 * count(*) FILTER (WHERE ${SIP_FAILED}) / count(*) END AS v
           FROM sip_calls WHERE project_id = $1 AND ended_at > now() - make_interval(mins => $2)`,
        ),
      );
    case 'participant_aborts':
      return num(
        await q(
          `SELECT count(*) AS v FROM participant_sessions WHERE project_id = $1
             AND left_reason = 'aborted' AND left_at > now() - make_interval(mins => $2)
             AND joined_at > now() - make_interval(mins => $2) - interval '1 day'`,
        ),
      );
    case 'deprovision_lag':
      // Minutes since the last successful Keycloak poll (platform-wide, shown per project).
      return num(
        await q(
          `SELECT extract(epoch FROM now() - to_timestamp(((value ->> 'at')::bigint) / 1000.0)) / 60 AS v
           FROM system_state WHERE key = 'deprovision.poll_status' AND (value ->> 'ok')::boolean`,
          [],
        ),
      );
    case 'otel_export_lag':
      return num(
        await q(
          `SELECT extract(epoch FROM now() - min(coalesce(last_success_at, cursor_ts))) / 60 AS v
           FROM otel_export_cursors WHERE project_id = $1 AND failures > 0`,
          [projectId],
        ),
      );
    case 'agent_unhealthy':
      return num(
        await q(
          `SELECT count(*) AS v FROM agent_definitions WHERE project_id = $1 AND health_ok = false
             AND health_checked_at > now() - make_interval(mins => $2)`,
        ),
      );
  }
}

const MESSAGES: Record<
  AlertKind,
  (v: number, r: Pick<RuleRow, 'threshold' | 'window_minutes'>) => string
> = {
  webhooks_stalled: (v) => `No LiveKit webhooks for ${Math.round(v)} min while rooms are live`,
  egress_failures: (v, r) => `${v} egress jobs failed in ${r.window_minutes} min`,
  sip_failure_rate: (v, r) => `${v.toFixed(1)}% of SIP calls failed in ${r.window_minutes} min`,
  participant_aborts: (v, r) => `${v} connections aborted in ${r.window_minutes} min`,
  deprovision_lag: (v) => `Keycloak deprovision poll last succeeded ${Math.round(v)} min ago`,
  otel_export_lag: (v) => `OTel export is ${Math.round(v)} min behind`,
  agent_unhealthy: (v) => `${v} agent(s) failing their health check`,
};

/** Every minute (worker): evaluate enabled rules, record state changes, notify (doc/12 §5). */
export async function evaluateAlerts(d: {
  pool: pg.Pool;
  registry: ProjectRegistry;
  notifier: Notifier;
  log: Logger;
  publicUrl: string;
}): Promise<{ evaluated: number; changed: number }> {
  const { rows } = await d.pool.query<RuleRow>(`SELECT * FROM alert_rules WHERE enabled`);
  const projects = await d.registry.all();
  let changed = 0;
  for (const r of rows) {
    const project = projects.find((p) => p.id === r.project_id);
    if (!project) continue;
    let value: number | null;
    try {
      value = await alertValue(d.pool, r.kind, r.project_id, r.window_minutes);
    } catch (err) {
      d.log.warn({ err, rule: r.name }, 'alert evaluation failed');
      continue;
    }
    // "deprovision_lag" with no successful poll at all is firing too.
    const firing =
      r.kind === 'deprovision_lag' && value === null
        ? true
        : value !== null && value >= r.threshold;
    const v = value ?? 0;
    const state = firing ? 'firing' : 'ok';
    await d.pool.query(
      `UPDATE alert_rules SET last_value = $2, last_eval_at = now(),
         state = $3, last_change_at = CASE WHEN state <> $3 THEN now() ELSE last_change_at END
       WHERE id = $1`,
      [r.id, v, state],
    );
    if (state === r.state) continue;
    changed++;
    const message = firing ? MESSAGES[r.kind](v, r) : `Resolved: ${MESSAGES[r.kind](v, r)}`;
    const notified = await notifyChannels(d.pool, d.notifier, r.project_id, r.channel_ids, {
      title: r.name,
      text: message,
      severity: firing ? 'critical' : 'resolved',
      project: project.slug,
      link: `${d.publicUrl.replace(/\/+$/, '')}/p/${project.slug}/alerts`,
    });
    await d.pool.query(
      `INSERT INTO alert_events (rule_id, project_id, state, value, message, notified)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [r.id, r.project_id, state, v, message, JSON.stringify(notified)],
    );
    d.log.info({ rule: r.name, project: project.slug, state, value: v }, 'alert state changed');
  }
  return { evaluated: rows.length, changed };
}

/** Alert rules and their history per project (P3-05). */
export class AlertService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async list(actor: Actor, p: ProjectContext): Promise<AlertRuleDto[]> {
    await assertPermission(this.audit, actor, p.id, 'alerts:read', 'alert.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<RuleRow>(sql`SELECT * FROM alert_rules WHERE project_id = ${p.id} ORDER BY name`),
    );
    return res.rows.map(dto);
  }

  async events(actor: Actor, p: ProjectContext): Promise<AlertEventDto[]> {
    await assertPermission(this.audit, actor, p.id, 'alerts:read', 'alert.events');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{
        id: string;
        rule_id: string;
        name: string;
        at: Date;
        state: 'ok' | 'firing';
        value: number;
        message: string;
      }>(sql`
        SELECT e.id, e.rule_id, r.name, e.at, e.state, e.value, e.message
        FROM alert_events e JOIN alert_rules r ON r.id = e.rule_id
        WHERE e.project_id = ${p.id} ORDER BY e.at DESC LIMIT 100`),
    );
    return res.rows.map((r) => ({
      id: r.id,
      ruleId: r.rule_id,
      ruleName: r.name,
      at: iso(r.at),
      state: r.state,
      value: r.value,
      message: r.message,
    }));
  }

  private async checkChannels(actor: Actor, p: ProjectContext, ids: string[]) {
    if (!ids.length) return;
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ n: string }>(sql`
        SELECT count(*) AS n FROM notification_channels
        WHERE project_id = ${p.id} AND id = ANY(${`{${ids.join(',')}}`}::uuid[])`),
    );
    if (Number(res.rows[0]?.n) !== new Set(ids).size)
      throw new ServiceError('validation', 'Invalid request', 'Unknown channel');
  }

  private parse(raw: AlertRuleInput) {
    const i = alertRuleInputSchema.parse(raw);
    if (ALERT_DEFAULTS[i.kind].unit === 'percent' && i.threshold > 100)
      throw new ServiceError('validation', 'Invalid request', 'A percentage is at most 100');
    return i;
  }

  async create(actor: Actor, p: ProjectContext, raw: AlertRuleInput): Promise<AlertRuleDto> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'alert.create');
    const i = this.parse(raw);
    await this.checkChannels(actor, p, i.channelIds);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'alert.create',
        target: { type: 'alert', id: i.name },
        details: i,
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<RuleRow>(sql`
              INSERT INTO alert_rules (project_id, name, kind, enabled, threshold, window_minutes, channel_ids, created_by_sub)
              VALUES (${p.id}, ${i.name}, ${i.kind}, ${i.enabled}, ${i.threshold}, ${i.windowMinutes},
                      ${`{${i.channelIds.join(',')}}`}::uuid[], ${actor.sub})
              RETURNING *`),
          );
          return dto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'An alert with this name exists');
          throw err;
        }
      },
    );
  }

  async update(
    actor: Actor,
    p: ProjectContext,
    id: string,
    raw: AlertRuleInput,
  ): Promise<AlertRuleDto> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'alert.update', {
      type: 'alert',
      id,
    });
    const i = this.parse(raw);
    await this.checkChannels(actor, p, i.channelIds);
    return audited(
      this.audit,
      { actor, projectId: p.id, action: 'alert.update', target: { type: 'alert', id }, details: i },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<RuleRow>(sql`
              UPDATE alert_rules SET name = ${i.name}, kind = ${i.kind}, enabled = ${i.enabled},
                threshold = ${i.threshold}, window_minutes = ${i.windowMinutes},
                channel_ids = ${`{${i.channelIds.join(',')}}`}::uuid[]
              WHERE project_id = ${p.id} AND id = ${id}::uuid RETURNING *`),
          );
          if (!res.rows[0]) throw notFound('Alert');
          return dto(res.rows[0]);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'An alert with this name exists');
          throw err;
        }
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'alert.delete', {
      type: 'alert',
      id,
    });
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'alert.delete', target: { type: 'alert', id } },
      async () => {
        const res = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(sql`DELETE FROM alert_rules WHERE project_id = ${p.id} AND id = ${id}::uuid`),
        );
        if (!res.rowCount) throw notFound('Alert');
      },
    );
  }
}

/** Keep alert history for 90 days (retention job). */
export async function alertEventRetention(pool: Pick<pg.Pool, 'query'>): Promise<number> {
  const res = await pool.query(`DELETE FROM alert_events WHERE at < now() - interval '90 days'`);
  return res.rowCount ?? 0;
}
