import { EgressStatus, IngressState_Status, TrackSource } from '@livekit/protocol';
import {
  AUTOMATION_EVENTS,
  automationInputSchema,
  type AutomationAction,
  type AutomationCondition,
  type AutomationDto,
  type AutomationField,
  type AutomationInput,
  type AutomationRunDto,
  type AutomationTrigger,
} from '@lkc/shared';
import { sql } from 'drizzle-orm';
import type { WebhookEvent } from 'livekit-server-sdk';
import type pg from 'pg';
import type { Logger } from 'pino';
import { systemActor, type Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import { participantKind } from '../livekit/dto.js';
import type { AgentService } from './agents.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import type { EgressService } from './egress.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import { notifyChannels, type Notifier } from './notify.js';
import type { ProjectContext, ProjectRegistry } from './projects.js';
import { fromLiveKitRoom } from './roomScope.js';
import type { RoomService } from './rooms.js';

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

type AutomationRow = {
  id: string;
  project_id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  created_by_sub: string | null;
  updated_at: Date | string;
  last_run_at: Date | string | null;
  last_status: string | null;
};

const dto = (r: AutomationRow): AutomationDto => ({
  id: r.id,
  name: r.name,
  enabled: r.enabled,
  trigger: r.trigger,
  conditions: r.conditions,
  actions: r.actions,
  createdBy: r.created_by_sub,
  updatedAt: iso(r.updated_at),
  lastRunAt: r.last_run_at ? iso(r.last_run_at) : null,
  lastStatus: r.last_status,
});

// ───────────── Pure helpers (unit-tested) ─────────────

/** The values a condition can test, read from the webhook event only. */
export function eventFields(
  project: ProjectContext,
  e: WebhookEvent,
): Partial<Record<AutomationField, string>> {
  const fullRoom = e.room?.name || e.egressInfo?.roomName || e.ingressInfo?.roomName || '';
  const room = fullRoom ? fromLiveKitRoom(project, fullRoom) : null;
  const out: Partial<Record<AutomationField, string>> = {};
  if (room) out.room = room;
  if (e.participant) {
    out['participant.identity'] = e.participant.identity;
    out['participant.name'] = e.participant.name;
    out['participant.kind'] = participantKind(e.participant.kind);
  }
  if (e.track) out['track.source'] = (TrackSource[e.track.source] ?? '').toLowerCase();
  if (e.egressInfo) {
    out['egress.status'] = (EgressStatus[e.egressInfo.status] ?? '')
      .replace(/^EGRESS_/, '')
      .toLowerCase();
    if (e.egressInfo.error) out['egress.error'] = e.egressInfo.error;
  }
  if (e.ingressInfo?.state)
    out['ingress.status'] = (IngressState_Status[e.ingressInfo.state.status] ?? '')
      .replace(/^ENDPOINT_/, '')
      .toLowerCase();
  return out;
}

function globToRegExp(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

export function matchesConditions(
  fields: Partial<Record<AutomationField, string>>,
  conditions: AutomationCondition[],
): boolean {
  return conditions.every((c) => {
    const v = fields[c.field];
    switch (c.op) {
      case 'exists':
        return v !== undefined && v !== '';
      case 'eq':
        return v === c.value;
      case 'neq':
        return v !== c.value;
      case 'contains':
        return v !== undefined && v.toLowerCase().includes(c.value.toLowerCase());
      case 'glob':
        return v !== undefined && globToRegExp(c.value).test(v);
    }
  });
}

function cronField(spec: string, value: number, min: number, max: number): boolean {
  return spec.split(',').some((part) => {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isInteger(step) || step < 1) return false;
    let lo = min,
      hi = max;
    if (range !== '*') {
      const [a, b] = range!.split('-');
      lo = Number(a);
      hi = b === undefined ? (stepRaw ? max : lo) : Number(b);
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return false;
    }
    return value >= lo && value <= hi && (value - lo) % step === 0;
  });
}

/** Five-field cron in UTC: minute hour day-of-month month day-of-week (0 or 7 = Sunday). */
export function cronMatches(cron: string, at: Date): boolean {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return false;
  const dow = at.getUTCDay();
  return (
    cronField(f[0]!, at.getUTCMinutes(), 0, 59) &&
    cronField(f[1]!, at.getUTCHours(), 0, 23) &&
    cronField(f[2]!, at.getUTCDate(), 1, 31) &&
    cronField(f[3]!, at.getUTCMonth() + 1, 1, 12) &&
    (cronField(f[4]!, dow, 0, 7) || (dow === 0 && cronField(f[4]!, 7, 0, 7)))
  );
}

// ───────────── CRUD ─────────────

/** Automations per project (doc/15 §2, P3-04). */
export class AutomationService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async list(actor: Actor, p: ProjectContext): Promise<AutomationDto[]> {
    await assertPermission(this.audit, actor, p.id, 'automations:read', 'automation.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<AutomationRow>(
        sql`SELECT * FROM automations WHERE project_id = ${p.id} ORDER BY name`,
      ),
    );
    return res.rows.map(dto);
  }

  async runs(actor: Actor, p: ProjectContext, id: string): Promise<AutomationRunDto[]> {
    await assertPermission(this.audit, actor, p.id, 'automations:read', 'automation.runs');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{
        id: string;
        automation_id: string;
        at: Date;
        trigger: string;
        status: AutomationRunDto['status'];
        detail: Record<string, unknown>;
      }>(sql`
        SELECT * FROM automation_runs WHERE project_id = ${p.id} AND automation_id = ${id}::uuid
        ORDER BY at DESC LIMIT 50`),
    );
    return res.rows.map((r) => ({
      id: r.id,
      automationId: r.automation_id,
      at: iso(r.at),
      trigger: r.trigger,
      status: r.status,
      detail: r.detail,
    }));
  }

  /** Actions may only point at this project's presets and channels. */
  private async checkRefs(actor: Actor, p: ProjectContext, actions: AutomationAction[]) {
    const presetIds = actions.flatMap((a) => (a.type === 'start_egress' ? [a.presetId] : []));
    const channelIds = actions.flatMap((a) => (a.type === 'notify' ? [a.channelId] : []));
    if (!presetIds.length && !channelIds.length) return;
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ n: number }>(sql`
        SELECT (SELECT count(*) FROM egress_presets WHERE project_id = ${p.id}
                  AND id = ANY(${`{${presetIds.join(',')}}`}::uuid[]))
             + (SELECT count(*) FROM notification_channels WHERE project_id = ${p.id}
                  AND id = ANY(${`{${channelIds.join(',')}}`}::uuid[])) AS n`),
    );
    if (Number(res.rows[0]?.n) !== new Set([...presetIds, ...channelIds]).size)
      throw new ServiceError('validation', 'Invalid request', 'Unknown preset or channel');
  }

  async create(actor: Actor, p: ProjectContext, raw: AutomationInput): Promise<AutomationDto> {
    await assertPermission(this.audit, actor, p.id, 'automations:write', 'automation.create');
    const i = automationInputSchema.parse(raw);
    await this.checkRefs(actor, p, i.actions);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'automation.create',
        target: { type: 'automation', id: i.name },
        details: { trigger: i.trigger, actions: i.actions.map((a) => a.type) },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<AutomationRow>(sql`
              INSERT INTO automations (project_id, name, enabled, trigger, conditions, actions, created_by_sub)
              VALUES (${p.id}, ${i.name}, ${i.enabled}, ${JSON.stringify(i.trigger)}::jsonb,
                      ${JSON.stringify(i.conditions)}::jsonb, ${JSON.stringify(i.actions)}::jsonb, ${actor.sub})
              RETURNING *`),
          );
          return dto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'An automation with this name exists');
          throw err;
        }
      },
    );
  }

  async update(
    actor: Actor,
    p: ProjectContext,
    id: string,
    raw: AutomationInput,
  ): Promise<AutomationDto> {
    await assertPermission(this.audit, actor, p.id, 'automations:write', 'automation.update', {
      type: 'automation',
      id,
    });
    const i = automationInputSchema.parse(raw);
    await this.checkRefs(actor, p, i.actions);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'automation.update',
        target: { type: 'automation', id },
        details: { enabled: i.enabled, trigger: i.trigger, actions: i.actions.map((a) => a.type) },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<AutomationRow>(sql`
              UPDATE automations SET name = ${i.name}, enabled = ${i.enabled},
                trigger = ${JSON.stringify(i.trigger)}::jsonb, conditions = ${JSON.stringify(i.conditions)}::jsonb,
                actions = ${JSON.stringify(i.actions)}::jsonb, updated_at = now()
              WHERE project_id = ${p.id} AND id = ${id}::uuid RETURNING *`),
          );
          if (!res.rows[0]) throw notFound('Automation');
          return dto(res.rows[0]);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'An automation with this name exists');
          throw err;
        }
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'automations:write', 'automation.delete', {
      type: 'automation',
      id,
    });
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'automation.delete', target: { type: 'automation', id } },
      async () => {
        const res = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(sql`DELETE FROM automations WHERE project_id = ${p.id} AND id = ${id}::uuid`),
        );
        if (!res.rowCount) throw notFound('Automation');
      },
    );
  }
}

// ───────────── Engine ─────────────

/** At most this many runs per automation per minute: a guard against loops (IMP-067). */
export const RUNS_PER_MINUTE = 30;

export type EngineDeps = {
  pool: pg.Pool;
  registry: ProjectRegistry;
  rooms: RoomService;
  egress: EgressService;
  agents: AgentService;
  notifier: Notifier;
  log: Logger;
};

/**
 * Runs automations (P3-04). Event triggers run in the server right after the webhook is committed
 * (latency matters for "record when the room starts"); schedules run from the jobs worker every
 * minute (IMP-066). Actions call the Service Layer as `system:automation:<id>`, so every effect is
 * audited like any other action (R4). A run is recorded once per (automation, trigger key).
 */
export class AutomationEngine {
  constructor(private readonly d: EngineDeps) {}

  async onEvent(project: ProjectContext, e: WebhookEvent): Promise<void> {
    if (!(AUTOMATION_EVENTS as readonly string[]).includes(e.event)) return;
    const { rows } = await this.d.pool.query<AutomationRow>(
      `SELECT * FROM automations WHERE project_id = $1 AND enabled
         AND trigger ->> 'type' = 'event' AND trigger ->> 'event' = $2`,
      [project.id, e.event],
    );
    if (!rows.length) return;
    const fields = eventFields(project, e);
    for (const a of rows) {
      if (!matchesConditions(fields, a.conditions)) continue;
      await this.run(project, a, e.id || `${e.event}:${e.createdAt}`, fields.room);
    }
  }

  /** Called every minute by the worker with the minute being processed. */
  async runSchedules(at: Date): Promise<number> {
    const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
    const { rows } = await this.d.pool.query<AutomationRow>(
      `SELECT * FROM automations WHERE enabled AND trigger ->> 'type' = 'schedule'`,
    );
    const projects = await this.d.registry.all();
    let n = 0;
    for (const a of rows) {
      if (a.trigger.type !== 'schedule' || !cronMatches(a.trigger.cron, minute)) continue;
      const project = projects.find((p) => p.id === a.project_id);
      if (!project) continue;
      await this.run(project, a, `schedule:${minute.toISOString()}`, undefined);
      n++;
    }
    return n;
  }

  private async run(
    project: ProjectContext,
    a: AutomationRow,
    triggerKey: string,
    eventRoom: string | undefined,
  ): Promise<void> {
    const recent = await this.d.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM automation_runs WHERE automation_id = $1 AND at > now() - interval '1 minute'`,
      [a.id],
    );
    // Claim the trigger first: a redelivered webhook or a second worker does not run it twice.
    const claimed = await this.d.pool.query<{ id: string }>(
      `INSERT INTO automation_runs (automation_id, project_id, trigger, status, detail)
       VALUES ($1, $2, $3, 'skipped', '{}') ON CONFLICT (automation_id, trigger) DO NOTHING RETURNING id`,
      [a.id, project.id, triggerKey],
    );
    const runId = claimed.rows[0]?.id;
    if (!runId) return;
    if (Number(recent.rows[0]?.n ?? 0) >= RUNS_PER_MINUTE) {
      await this.finish(a.id, runId, 'skipped', {
        reason: `more than ${RUNS_PER_MINUTE} runs a minute`,
      });
      return;
    }

    const actor = systemActor(`automation:${a.name}`);
    const results: Array<{ action: string; ok: boolean; error?: string; result?: unknown }> = [];
    for (const action of a.actions) {
      try {
        results.push({
          action: action.type,
          ok: true,
          result: await this.act(project, actor, action, eventRoom, a),
        });
      } catch (err) {
        results.push({
          action: action.type,
          ok: false,
          error: err instanceof ServiceError && err.detail ? err.detail : (err as Error).message,
        });
        break; // later actions often depend on earlier ones (record, then notify)
      }
    }
    const status = results.every((r) => r.ok) ? 'success' : 'error';
    await this.finish(a.id, runId, status, { room: eventRoom ?? null, actions: results });
    if (status === 'error')
      this.d.log.warn({ automation: a.name, project: project.slug, results }, 'automation failed');
  }

  private async finish(automationId: string, runId: string, status: string, detail: unknown) {
    await this.d.pool.query(
      `UPDATE automation_runs SET status = $2, detail = $3::jsonb WHERE id = $1`,
      [runId, status, JSON.stringify(detail)],
    );
    await this.d.pool.query(
      `UPDATE automations SET last_run_at = now(), last_status = $2 WHERE id = $1`,
      [automationId, status],
    );
  }

  private async act(
    p: ProjectContext,
    actor: Actor,
    action: AutomationAction,
    eventRoom: string | undefined,
    a: AutomationRow,
  ): Promise<unknown> {
    const roomOf = (r?: string) => {
      const room = r ?? eventRoom;
      if (!room) throw new ServiceError('validation', 'Invalid request', 'No room for this action');
      return room;
    };
    switch (action.type) {
      case 'start_egress': {
        const preset = (await this.d.egress.presets(actor, p)).find(
          (x) => x.id === action.presetId,
        );
        if (!preset?.output.storageTargetId)
          throw new ServiceError(
            'validation',
            'Invalid request',
            'Preset missing or without a storage target',
          );
        const eg = await this.d.egress.start(actor, p, {
          type: preset.type,
          room: roomOf(action.room),
          presetId: preset.id,
          output: { storageTargetId: preset.output.storageTargetId, streamUrls: [] },
        });
        return { egressId: eg.egressId };
      }
      case 'dispatch_agent': {
        const d = await this.d.agents.dispatch(actor, p, {
          room: roomOf(action.room),
          agentName: action.agentName,
          ...(action.metadata ? { metadata: action.metadata } : {}),
        });
        return { dispatchId: d.id };
      }
      case 'end_room':
        await this.d.rooms.end(actor, p, roomOf(action.room));
        return { ended: roomOf(action.room) };
      case 'remove_participant': {
        if (!action.identity)
          throw new ServiceError('validation', 'Invalid request', 'No identity');
        await this.d.rooms.removeParticipant(actor, p, roomOf(action.room), action.identity);
        return { removed: action.identity };
      }
      case 'notify': {
        const [out] = await notifyChannels(this.d.pool, this.d.notifier, p.id, [action.channelId], {
          title: `Automation: ${a.name}`,
          text: action.message.replaceAll('{room}', eventRoom ?? ''),
          severity: 'info',
          project: p.slug,
        });
        if (!out) throw new ServiceError('not-found', 'Not found', 'Channel not found');
        if (!out.ok) throw new Error(out.error ?? 'notification failed');
        return { notified: action.channelId };
      }
    }
  }
}

/** Keep automation_runs for 30 days (run by the retention job). */
export async function automationRunRetention(pool: Pick<pg.Pool, 'query'>): Promise<number> {
  const res = await pool.query(`DELETE FROM automation_runs WHERE at < now() - interval '30 days'`);
  return res.rowCount ?? 0;
}
