import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Logger } from 'pino';
import { ParticipantInfo_Kind } from '@livekit/protocol';
import {
  agentDefinitionInputSchema,
  createDispatchSchema,
  type ActiveAgentDto,
  type AgentDefinitionDto,
  type AgentDefinitionInput,
  type AgentDispatchDto,
  type CreateDispatchInput,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

type DefRow = {
  id: string;
  agent_name: string;
  description: string;
  health_url: string | null;
  health_ok: boolean | null;
  health_checked_at: Date | string | null;
  health_error: string | null;
};

const defDto = (r: DefRow): AgentDefinitionDto => ({
  id: r.id,
  agentName: r.agent_name,
  description: r.description,
  healthUrl: r.health_url,
  health: {
    ok: r.health_ok,
    checkedAt: r.health_checked_at ? new Date(r.health_checked_at).toISOString() : null,
    error: r.health_error,
  },
});

/** Rooms scanned for agents / dispatches at once: a guard for very large projects. */
const MAX_ROOMS = 100;

/**
 * P2-07. LiveKit self-hosted has no list of workers (doc/06 §2.10): "active agents" are AGENT
 * participants in this project's rooms, and health comes from endpoints registered here.
 */
export class AgentService {
  constructor(
    private readonly db: Db,
    private readonly livekit: LiveKitAdapter,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private async projectRooms(p: ProjectContext): Promise<string[]> {
    const rooms = await this.livekit.call(() => this.livekit.rooms(p.connection).listRooms());
    return rooms
      .map((r) => r.name)
      .filter((n) => n.startsWith(p.roomPrefix))
      .slice(0, MAX_ROOMS);
  }

  async active(actor: Actor, p: ProjectContext): Promise<ActiveAgentDto[]> {
    await assertPermission(this.audit, actor, p.id, 'agents:read', 'agent.list');
    const out: ActiveAgentDto[] = [];
    for (const full of await this.projectRooms(p)) {
      const people = await this.livekit.call(() =>
        this.livekit.rooms(p.connection).listParticipants(full),
      );
      for (const x of people.filter((x) => x.kind === ParticipantInfo_Kind.AGENT))
        out.push({
          room: fromLiveKitRoom(p, full) ?? full,
          identity: x.identity,
          name: x.name,
          agentName: x.attributes?.['lk.agent.name'] || x.attributes?.['agentName'] || null,
          joinedAt:
            Number(x.joinedAt) > 0 ? new Date(Number(x.joinedAt) * 1000).toISOString() : null,
        });
    }
    return out;
  }

  async dispatches(actor: Actor, p: ProjectContext, room?: string): Promise<AgentDispatchDto[]> {
    await assertPermission(this.audit, actor, p.id, 'agents:read', 'agent.dispatch.list');
    const rooms = room ? [toLiveKitRoom(p, room)] : await this.projectRooms(p);
    const c = this.livekit.agentDispatch(p.connection);
    const out: AgentDispatchDto[] = [];
    for (const full of rooms) {
      const list = await this.livekit.call(() => c.listDispatch(full)).catch(() => []);
      for (const d of list)
        out.push({
          id: d.id,
          room: fromLiveKitRoom(p, d.room) ?? d.room,
          agentName: d.agentName,
          metadata: d.metadata,
          jobs: d.state?.jobs.length ?? 0,
        });
    }
    return out;
  }

  async dispatch(
    actor: Actor,
    p: ProjectContext,
    raw: CreateDispatchInput,
  ): Promise<AgentDispatchDto> {
    await assertPermission(this.audit, actor, p.id, 'agents:dispatch', 'agent.dispatch.create');
    const i = createDispatchSchema.parse(raw);
    if (i.metadata) {
      try {
        JSON.parse(i.metadata);
      } catch {
        throw new ServiceError('validation', 'Invalid request', 'metadata must be JSON');
      }
    }
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'agent.dispatch.create',
        target: { type: 'room', id: i.room },
        details: { agentName: i.agentName },
      },
      async () => {
        const d = await this.livekit.call(() =>
          this.livekit
            .agentDispatch(p.connection)
            .createDispatch(toLiveKitRoom(p, i.room), i.agentName, {
              ...(i.metadata ? { metadata: i.metadata } : {}),
            }),
        );
        return { id: d.id, room: i.room, agentName: d.agentName, metadata: d.metadata, jobs: 0 };
      },
    );
  }

  async deleteDispatch(actor: Actor, p: ProjectContext, room: string, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'agents:dispatch', 'agent.dispatch.delete', {
      type: 'dispatch',
      id,
    });
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'agent.dispatch.delete',
        target: { type: 'dispatch', id },
        details: { room },
      },
      () =>
        this.livekit.call(() =>
          this.livekit.agentDispatch(p.connection).deleteDispatch(id, toLiveKitRoom(p, room)),
        ),
    );
  }

  // ───── Definitions (names + health endpoints, Settings) ─────

  async definitions(actor: Actor, p: ProjectContext): Promise<AgentDefinitionDto[]> {
    await assertPermission(this.audit, actor, p.id, 'agents:read', 'agent.definition.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<DefRow>(
        sql`SELECT * FROM agent_definitions WHERE project_id = ${p.id} ORDER BY agent_name`,
      ),
    );
    return res.rows.map(defDto);
  }

  async createDefinition(
    actor: Actor,
    p: ProjectContext,
    raw: AgentDefinitionInput,
  ): Promise<AgentDefinitionDto> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'agent.definition.create');
    const i = agentDefinitionInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'agent.definition.create',
        target: { type: 'agent', id: i.agentName },
        details: { ...i },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<DefRow>(sql`
              INSERT INTO agent_definitions (project_id, agent_name, description, health_url)
              VALUES (${p.id}, ${i.agentName}, ${i.description}, ${i.healthUrl ?? null}) RETURNING *`),
          );
          return defDto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err)) throw new ServiceError('conflict', 'Conflict', 'This agent exists');
          throw err;
        }
      },
    );
  }

  async deleteDefinition(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'project:settings', 'agent.definition.delete', {
      type: 'agent',
      id,
    });
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'agent.definition.delete', target: { type: 'agent', id } },
      async () => {
        const res = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM agent_definitions WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
        if (!res.rowCount) throw notFound('Agent');
      },
    );
  }
}

/**
 * Job `agent-health` (doc/06 §2.10): GET each registered health URL with a short timeout.
 * 2xx = healthy. Runs as the jobs role, so it sees every project.
 */
export async function checkAgentHealth(
  pool: pg.Pool,
  log: Logger,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 3000,
): Promise<{ checked: number; failed: number }> {
  const { rows } = await pool.query<{ id: string; health_url: string }>(
    `SELECT id, health_url FROM agent_definitions WHERE health_url IS NOT NULL`,
  );
  let failed = 0;
  for (const r of rows) {
    let ok = false;
    let error: string | null = null;
    try {
      const res = await fetchFn(r.health_url, { signal: AbortSignal.timeout(timeoutMs) });
      ok = res.ok;
      if (!ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = (err as Error).message.slice(0, 200);
    }
    if (!ok) failed++;
    await pool.query(
      `UPDATE agent_definitions SET health_ok = $2, health_error = $3, health_checked_at = now() WHERE id = $1`,
      [r.id, ok, error],
    );
  }
  if (failed) log.warn({ failed, checked: rows.length }, 'agent-health: unhealthy agents');
  return { checked: rows.length, failed };
}
