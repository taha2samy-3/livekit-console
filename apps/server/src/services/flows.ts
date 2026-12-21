import {
  createFlowSchema,
  flowDefinitionSchema,
  publishFlowSchema,
  recordCheckpointSchema,
  resolveResumeState,
  resumeFlowRunSchema,
  saveFlowDraftSchema,
  startFlowRunSchema,
  validateFlowDefinition,
  type CompletedToolRecord,
  type CreateFlowInput,
  type FlowCheckpointDto,
  type FlowDefinition,
  type FlowRunDto,
  type FlowSummaryDto,
  type FlowVersionDto,
  type ResumePlan,
} from '@lkc/shared';
import { sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

type FlowRow = {
  id: string;
  slug: string;
  name: string;
  updated_at: Date;
  latest_version: string | number | null;
  staging_version: string | number | null;
  production_version: string | number | null;
};

type VersionRow = {
  version: number;
  status: 'draft' | 'published';
  definition: FlowDefinition;
  created_by_sub: string | null;
  published_by_sub: string | null;
  created_at: Date;
};

type RunRow = {
  id: string;
  flow_id: string;
  flow_version: number;
  room_sid: string | null;
  room_name: string | null;
  participant_identity: string | null;
  status: FlowRunDto['status'];
  current_node_id: string | null;
  seq: number;
  attempt: number;
  state_json: Record<string, unknown>;
  completed_tools: Record<string, CompletedToolRecord>;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  last_error: string | null;
  started_at: Date;
  updated_at: Date;
  ended_at: Date | null;
};

type CheckpointRow = {
  id: string;
  run_id: string;
  seq: number;
  event: FlowCheckpointDto['event'];
  node_id: string;
  detail: Record<string, unknown>;
  created_at: Date;
};

export const DEFAULT_FLOW_DEFINITION: FlowDefinition = {
  schemaVersion: 1,
  nodes: [
    { id: 'start', type: 'start', label: 'Start call', config: { inputs: ['ticket_id'] } },
    {
      id: 'greet',
      type: 'say',
      label: 'Welcome',
      config: { text: 'Hello, how can I help with ticket {{ticket_id}}?' },
    },
    { id: 'collect_issue', type: 'collect', label: 'Collect issue', config: { variable: 'issue' } },
    {
      id: 'create_ticket',
      type: 'http_tool',
      label: 'Update ticket',
      config: { idempotencyKey: 'ticket-{{ticket_id}}-update' },
    },
    { id: 'end', type: 'end', label: 'End call', config: {} },
  ],
  edges: [
    { id: 'e-start-greet', source: 'start', target: 'greet' },
    { id: 'e-greet-collect', source: 'greet', target: 'collect_issue' },
    { id: 'e-collect-tool', source: 'collect_issue', target: 'create_ticket' },
    { id: 'e-tool-end', source: 'create_ticket', target: 'end' },
  ],
};

const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : new Date(v).toISOString();

const runDto = (r: RunRow): FlowRunDto => ({
  id: r.id,
  flowId: r.flow_id,
  flowVersion: r.flow_version,
  roomSid: r.room_sid,
  roomName: r.room_name,
  participantIdentity: r.participant_identity,
  status: r.status,
  currentNodeId: r.current_node_id,
  seq: r.seq,
  attempt: r.attempt,
  stateJson: r.state_json ?? {},
  completedTools: r.completed_tools ?? {},
  leaseOwner: r.lease_owner,
  leaseExpiresAt: r.lease_expires_at ? iso(r.lease_expires_at) : null,
  lastError: r.last_error,
  startedAt: iso(r.started_at),
  updatedAt: iso(r.updated_at),
  endedAt: r.ended_at ? iso(r.ended_at) : null,
});

const checkpointDto = (r: CheckpointRow): FlowCheckpointDto => ({
  id: r.id,
  runId: r.run_id,
  seq: r.seq,
  event: r.event,
  nodeId: r.node_id,
  detail: r.detail ?? {},
  createdAt: iso(r.created_at),
});

const versionDto = (r: VersionRow): FlowVersionDto => ({
  version: r.version,
  status: r.status,
  definition: flowDefinitionSchema.parse(r.definition),
  createdBy: r.created_by_sub,
  publishedBy: r.published_by_sub,
  createdAt: iso(r.created_at),
});

/**
 * AI Flow Builder service with immutable versioning and crash-recovery checkpointing
 * (doc/15, ADR-009, ADR-018). Every mutation checks RBAC (R3) and writes audit (R4).
 */
export class FlowService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private async requireFlow(actor: Actor, p: ProjectContext, slug: string) {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ id: string; slug: string; name: string; updated_at: Date }>(
        sql`SELECT id, slug, name, updated_at FROM flows WHERE project_id = ${p.id} AND slug = ${slug}`,
      ),
    );
    const row = res.rows[0];
    if (!row) throw notFound('Flow');
    return row;
  }

  async list(actor: Actor, p: ProjectContext): Promise<FlowSummaryDto[]> {
    await assertPermission(this.audit, actor, p.id, 'flows:read', 'flow.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<FlowRow>(sql`
        SELECT f.id, f.slug, f.name, f.updated_at,
               (SELECT max(v.version) FROM flow_versions v WHERE v.flow_id = f.id) AS latest_version,
               (SELECT p1.version FROM flow_pointers p1 WHERE p1.flow_id = f.id AND p1.environment = 'staging') AS staging_version,
               (SELECT p2.version FROM flow_pointers p2 WHERE p2.flow_id = f.id AND p2.environment = 'production') AS production_version
        FROM flows f
        WHERE f.project_id = ${p.id}
        ORDER BY f.name`),
    );
    return res.rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      latestVersion: Number(r.latest_version ?? 1),
      stagingVersion: r.staging_version !== null ? Number(r.staging_version) : null,
      productionVersion: r.production_version !== null ? Number(r.production_version) : null,
      updatedAt: iso(r.updated_at),
    }));
  }

  async create(actor: Actor, p: ProjectContext, raw: CreateFlowInput): Promise<FlowSummaryDto> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.create');
    const i = createFlowSchema.parse(raw);
    const def = i.definition ?? DEFAULT_FLOW_DEFINITION;
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'flow.create',
        target: { type: 'flow', id: i.slug },
        details: { name: i.name },
      },
      async () => {
        try {
          const row = await scoped(this.db, this.scope(actor, p), async (tx) => {
            const ins = await tx.execute<{
              id: string;
              slug: string;
              name: string;
              updated_at: Date;
            }>(
              sql`INSERT INTO flows (project_id, slug, name, created_by_sub)
                  VALUES (${p.id}, ${i.slug}, ${i.name}, ${actor.sub})
                  RETURNING id, slug, name, updated_at`,
            );
            const f = ins.rows[0]!;
            await tx.execute(sql`
              INSERT INTO flow_versions (flow_id, project_id, version, definition, schema_version, status, created_by_sub)
              VALUES (${f.id}, ${p.id}, 1, ${JSON.stringify(def)}::jsonb, 1, 'draft', ${actor.sub})`);
            return f;
          });
          return {
            id: row.id,
            slug: row.slug,
            name: row.name,
            latestVersion: 1,
            stagingVersion: null,
            productionVersion: null,
            updatedAt: iso(row.updated_at),
          };
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A flow with this slug already exists');
          throw err;
        }
      },
    );
  }

  async getVersions(
    actor: Actor,
    p: ProjectContext,
    slug: string,
  ): Promise<{
    flow: { id: string; slug: string; name: string };
    versions: FlowVersionDto[];
    pointers: Record<'staging' | 'production', number | null>;
  }> {
    await assertPermission(this.audit, actor, p.id, 'flows:read', 'flow.get', {
      type: 'flow',
      id: slug,
    });
    const flow = await this.requireFlow(actor, p, slug);
    const [vers, ptrs] = await Promise.all([
      scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<VersionRow>(sql`
          SELECT version, status, definition, created_by_sub, published_by_sub, created_at
          FROM flow_versions WHERE flow_id = ${flow.id} ORDER BY version DESC`),
      ),
      scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<{ environment: 'staging' | 'production'; version: number }>(sql`
          SELECT environment, version FROM flow_pointers WHERE flow_id = ${flow.id}`),
      ),
    ]);
    const pointers: Record<'staging' | 'production', number | null> = {
      staging: null,
      production: null,
    };
    for (const r of ptrs.rows) pointers[r.environment] = r.version;
    return {
      flow: { id: flow.id, slug: flow.slug, name: flow.name },
      versions: vers.rows.map(versionDto),
      pointers,
    };
  }

  async saveDraft(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    raw: unknown,
  ): Promise<FlowVersionDto> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.draft.save', {
      type: 'flow',
      id: slug,
    });
    const { definition } = saveFlowDraftSchema.parse(raw);
    const flow = await this.requireFlow(actor, p, slug);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'flow.draft.save',
        target: { type: 'flow', id: slug },
        details: { nodes: definition.nodes.length, edges: definition.edges.length },
      },
      async () =>
        scoped(this.db, this.scope(actor, p), async (tx) => {
          const latest = await tx.execute<{ v: string | number | null }>(
            sql`SELECT max(version) AS v FROM flow_versions WHERE flow_id = ${flow.id}`,
          );
          const next = Number(latest.rows[0]?.v ?? 0) + 1;
          const ins = await tx.execute<VersionRow>(sql`
            INSERT INTO flow_versions (flow_id, project_id, version, definition, schema_version, status, created_by_sub)
            VALUES (${flow.id}, ${p.id}, ${next}, ${JSON.stringify(definition)}::jsonb, 1, 'draft', ${actor.sub})
            RETURNING version, status, definition, created_by_sub, published_by_sub, created_at`);
          await tx.execute(sql`UPDATE flows SET updated_at = now() WHERE id = ${flow.id}`);
          return versionDto(ins.rows[0]!);
        }),
    );
  }

  async publish(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    raw: unknown,
  ): Promise<{ version: number; environment: 'staging' | 'production' }> {
    await assertPermission(this.audit, actor, p.id, 'flows:publish', 'flow.publish', {
      type: 'flow',
      id: slug,
    });
    const { version, environment } = publishFlowSchema.parse(raw);
    const flow = await this.requireFlow(actor, p, slug);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'flow.publish',
        target: { type: 'flow', id: slug },
        details: { version, environment },
      },
      async () =>
        scoped(this.db, this.scope(actor, p), async (tx) => {
          const res = await tx.execute<VersionRow>(sql`
            SELECT version, status, definition, created_by_sub, published_by_sub, created_at
            FROM flow_versions WHERE flow_id = ${flow.id} AND version = ${version}`);
          const row = res.rows[0];
          if (!row) throw notFound('Flow version');
          const def = flowDefinitionSchema.parse(row.definition);
          const issues = validateFlowDefinition(def);
          if (issues.length > 0) {
            throw new ServiceError(
              'validation',
              'Flow validation failed',
              issues.map((i) => i.message).join('; '),
            );
          }
          await tx.execute(sql`
            UPDATE flow_versions
            SET status = 'published', published_by_sub = coalesce(published_by_sub, ${actor.sub})
            WHERE flow_id = ${flow.id} AND version = ${version}`);
          await tx.execute(sql`
            INSERT INTO flow_pointers (flow_id, project_id, environment, version)
            VALUES (${flow.id}, ${p.id}, ${environment}, ${version})
            ON CONFLICT (flow_id, environment)
            DO UPDATE SET version = EXCLUDED.version, updated_at = now()`);
          return { version, environment };
        }),
    );
  }

  async deleteFlow(actor: Actor, p: ProjectContext, slug: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.delete', {
      type: 'flow',
      id: slug,
    });
    const flow = await this.requireFlow(actor, p, slug);
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'flow.delete', target: { type: 'flow', id: slug } },
      async () => {
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(sql`DELETE FROM flows WHERE project_id = ${p.id} AND id = ${flow.id}`),
        );
      },
    );
  }

  // ───────────── Runs & Crash-Recovery Checkpointing (ADR-018) ─────────────

  async listRuns(actor: Actor, p: ProjectContext, slug: string): Promise<FlowRunDto[]> {
    await assertPermission(this.audit, actor, p.id, 'flows:read', 'flow.run.list', {
      type: 'flow',
      id: slug,
    });
    const flow = await this.requireFlow(actor, p, slug);
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<RunRow>(sql`
        SELECT * FROM flow_runs
        WHERE project_id = ${p.id} AND flow_id = ${flow.id}
        ORDER BY updated_at DESC LIMIT 50`),
    );
    return res.rows.map(runDto);
  }

  async startRun(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    raw: unknown,
  ): Promise<{ run: FlowRunDto; resume: ResumePlan }> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.run.start', {
      type: 'flow',
      id: slug,
    });
    const i = startFlowRunSchema.parse(raw);
    const flow = await this.requireFlow(actor, p, slug);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'flow.run.start',
        target: { type: 'flow', id: slug },
        details: { environment: i.environment, roomName: i.roomName },
      },
      async () =>
        scoped(this.db, this.scope(actor, p), async (tx) => {
          const ptr = await tx.execute<{ version: number }>(sql`
            SELECT version FROM flow_pointers
            WHERE flow_id = ${flow.id} AND environment = ${i.environment}`);
          const version = ptr.rows[0]?.version;
          if (!version)
            throw new ServiceError(
              'conflict',
              'Flow not published',
              `No version published to ${i.environment}`,
            );
          const vr = await tx.execute<VersionRow>(sql`
            SELECT version, status, definition, created_by_sub, published_by_sub, created_at
            FROM flow_versions WHERE flow_id = ${flow.id} AND version = ${version}`);
          const def = flowDefinitionSchema.parse(vr.rows[0]!.definition);
          const startNode = def.nodes.find((n) => n.type === 'start')?.id ?? def.nodes[0]!.id;

          const ins = await tx.execute<RunRow>(sql`
            INSERT INTO flow_runs (
              project_id, flow_id, flow_version, room_sid, room_name, participant_identity,
              status, current_node_id, seq, attempt, state_json, completed_tools, lease_owner, lease_expires_at
            ) VALUES (
              ${p.id}, ${flow.id}, ${version}, ${i.roomSid ?? null}, ${i.roomName ?? null}, ${i.participantIdentity ?? null},
              'running', ${startNode}, 1, 1, ${JSON.stringify(i.initialState)}::jsonb, '{}'::jsonb,
              ${i.workerId}, now() + interval '60 seconds'
            ) RETURNING *`);
          const run = runDto(ins.rows[0]!);
          await tx.execute(sql`
            INSERT INTO flow_checkpoints (project_id, run_id, seq, event, node_id, detail)
            VALUES (${p.id}, ${run.id}, 1, 'node_entered', ${startNode}, ${JSON.stringify({ workerId: i.workerId })}::jsonb)`);
          return {
            run,
            resume: resolveResumeState(def, run, [
              { seq: 1, event: 'node_entered', nodeId: startNode },
            ]),
          };
        }),
    );
  }

  async getRunDetail(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    runId: string,
  ): Promise<{ run: FlowRunDto; checkpoints: FlowCheckpointDto[]; resume: ResumePlan }> {
    await assertPermission(this.audit, actor, p.id, 'flows:read', 'flow.run.get', {
      type: 'flow_run',
      id: runId,
    });
    const flow = await this.requireFlow(actor, p, slug);
    return scoped(this.db, this.scope(actor, p), async (tx) => {
      const rr = await tx.execute<RunRow>(sql`
        SELECT * FROM flow_runs WHERE project_id = ${p.id} AND flow_id = ${flow.id} AND id = ${runId}::uuid`);
      const row = rr.rows[0];
      if (!row) throw notFound('Flow run');
      const [cps, vr] = await Promise.all([
        tx.execute<CheckpointRow>(sql`
          SELECT * FROM flow_checkpoints WHERE run_id = ${row.id} ORDER BY seq ASC`),
        tx.execute<VersionRow>(sql`
          SELECT version, status, definition, created_by_sub, published_by_sub, created_at
          FROM flow_versions WHERE flow_id = ${flow.id} AND version = ${row.flow_version}`),
      ]);
      const run = runDto(row);
      const checkpoints = cps.rows.map(checkpointDto);
      const def = flowDefinitionSchema.parse(vr.rows[0]!.definition);
      return { run, checkpoints, resume: resolveResumeState(def, run, checkpoints) };
    });
  }

  /**
   * Appends a checkpoint with optimistic locking (`expectedSeq`) and atomically updates
   * `current_node_id`, `state_json`, `completed_tools`, and lease expiry.
   */
  async recordCheckpoint(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    runId: string,
    raw: unknown,
  ): Promise<{ run: FlowRunDto; checkpoint: FlowCheckpointDto }> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.run.checkpoint', {
      type: 'flow_run',
      id: runId,
    });
    const i = recordCheckpointSchema.parse(raw);
    const flow = await this.requireFlow(actor, p, slug);
    return scoped(this.db, this.scope(actor, p), async (tx) => {
      const curRes = await tx.execute<RunRow>(sql`
        SELECT * FROM flow_runs WHERE project_id = ${p.id} AND flow_id = ${flow.id} AND id = ${runId}::uuid FOR UPDATE`);
      const cur = curRes.rows[0];
      if (!cur) throw notFound('Flow run');
      if (cur.seq !== i.expectedSeq) {
        throw new ServiceError(
          'conflict',
          'Checkpoint conflict',
          `Expected seq ${i.expectedSeq} but run is at seq ${cur.seq}`,
        );
      }
      const nextSeq = cur.seq + 1;
      const nextState = { ...(cur.state_json ?? {}), ...(i.statePatch ?? {}) };
      const nextTools: Record<string, CompletedToolRecord> = { ...(cur.completed_tools ?? {}) };
      if (i.event === 'tool_completed' && i.toolResult) {
        nextTools[i.toolResult.idempotencyKey] = {
          idempotencyKey: i.toolResult.idempotencyKey,
          nodeId: i.nodeId,
          ...(i.toolResult.resultSummary !== undefined
            ? { resultSummary: i.toolResult.resultSummary }
            : {}),
          at: new Date().toISOString(),
        };
      }
      const nextStatus = i.status ?? (i.event === 'node_failed' ? 'failed' : cur.status);
      const nextNode = i.nextNodeId === undefined ? cur.current_node_id : i.nextNodeId;
      const ended = nextStatus === 'completed' || nextStatus === 'failed';

      const upd = await tx.execute<RunRow>(sql`
        UPDATE flow_runs
        SET seq = ${nextSeq},
            status = ${nextStatus},
            current_node_id = ${nextNode},
            state_json = ${JSON.stringify(nextState)}::jsonb,
            completed_tools = ${JSON.stringify(nextTools)}::jsonb,
            lease_owner = ${ended ? null : i.workerId},
            lease_expires_at = ${ended ? null : sql`now() + make_interval(secs => ${i.leaseSeconds})`},
            last_error = ${i.event === 'node_failed' ? (i.error ?? 'Node failed') : null},
            updated_at = now(),
            ended_at = ${ended ? sql`now()` : null}
        WHERE id = ${cur.id}
        RETURNING *`);
      const detail = {
        workerId: i.workerId,
        ...(i.error ? { error: i.error } : {}),
        ...(i.toolResult ? { idempotencyKey: i.toolResult.idempotencyKey } : {}),
      };
      const cp = await tx.execute<CheckpointRow>(sql`
        INSERT INTO flow_checkpoints (project_id, run_id, seq, event, node_id, detail)
        VALUES (${p.id}, ${cur.id}, ${nextSeq}, ${i.event}, ${i.nodeId}, ${JSON.stringify(detail)}::jsonb)
        RETURNING *`);
      return { run: runDto(upd.rows[0]!), checkpoint: checkpointDto(cp.rows[0]!) };
    });
  }

  /**
   * Reclaims a crashed/failed/expired-lease run for a restarted worker and returns the exact
   * `ResumePlan` (pinned version, next node, restored vars, and completed tools to skip).
   */
  async resumeRun(
    actor: Actor,
    p: ProjectContext,
    slug: string,
    runId: string,
    raw: unknown,
  ): Promise<{ run: FlowRunDto; resume: ResumePlan }> {
    await assertPermission(this.audit, actor, p.id, 'flows:write', 'flow.run.resume', {
      type: 'flow_run',
      id: runId,
    });
    const i = resumeFlowRunSchema.parse(raw);
    const flow = await this.requireFlow(actor, p, slug);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'flow.run.resume',
        target: { type: 'flow_run', id: runId },
        details: { workerId: i.workerId, force: i.force },
      },
      async () =>
        scoped(this.db, this.scope(actor, p), async (tx) => {
          const rr = await tx.execute<RunRow>(sql`
            SELECT * FROM flow_runs WHERE project_id = ${p.id} AND flow_id = ${flow.id} AND id = ${runId}::uuid FOR UPDATE`);
          const cur = rr.rows[0];
          if (!cur) throw notFound('Flow run');
          if (cur.status === 'completed') {
            throw new ServiceError('conflict', 'Already completed', 'Completed runs cannot resume');
          }
          const leaseActive =
            cur.lease_expires_at &&
            new Date(cur.lease_expires_at).getTime() > Date.now() &&
            cur.status !== 'failed';
          if (leaseActive && !i.force) {
            throw new ServiceError(
              'conflict',
              'Lease still active',
              `Run is held by "${cur.lease_owner ?? 'another worker'}" until ${iso(cur.lease_expires_at!)}`,
            );
          }

          const nextSeq = cur.seq + 1;
          const nextNode = cur.current_node_id ?? 'start';
          const upd = await tx.execute<RunRow>(sql`
            UPDATE flow_runs
            SET seq = ${nextSeq},
                status = 'resuming',
                attempt = attempt + 1,
                lease_owner = ${i.workerId},
                lease_expires_at = now() + make_interval(secs => ${i.leaseSeconds}),
                updated_at = now(),
                ended_at = NULL
            WHERE id = ${cur.id}
            RETURNING *`);
          await tx.execute(sql`
            INSERT INTO flow_checkpoints (project_id, run_id, seq, event, node_id, detail)
            VALUES (${p.id}, ${cur.id}, ${nextSeq}, 'resumed', ${nextNode}, ${JSON.stringify({ workerId: i.workerId, force: i.force })}::jsonb)`);

          const [cps, vr] = await Promise.all([
            tx.execute<CheckpointRow>(sql`
              SELECT * FROM flow_checkpoints WHERE run_id = ${cur.id} ORDER BY seq ASC`),
            tx.execute<VersionRow>(sql`
              SELECT version, status, definition, created_by_sub, published_by_sub, created_at
              FROM flow_versions WHERE flow_id = ${flow.id} AND version = ${cur.flow_version}`),
          ]);
          const run = runDto(upd.rows[0]!);
          const def = flowDefinitionSchema.parse(vr.rows[0]!.definition);
          return {
            run,
            resume: resolveResumeState(def, run, cps.rows.map(checkpointDto)),
          };
        }),
    );
  }
}
