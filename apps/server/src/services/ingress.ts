import { sql } from 'drizzle-orm';
import { IngressInput, IngressState_Status, type IngressInfo } from '@livekit/protocol';
import {
  createIngressSchema,
  type CreateIngressInput,
  type IngressCreatedDto,
  type IngressDto,
  type IngressType,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound } from './errors.js';
import type { ProjectContext } from './projects.js';
import { toLiveKitRoom } from './roomScope.js';

const INPUT: Record<IngressType, IngressInput> = {
  rtmp: IngressInput.RTMP_INPUT,
  whip: IngressInput.WHIP_INPUT,
  url: IngressInput.URL_INPUT,
};

type Row = {
  ingress_id: string;
  name: string;
  type: IngressType;
  room_name: string;
  created_by_sub: string | null;
  created_at: Date | string;
};

function dto(r: Row, info: IngressInfo | undefined): IngressDto {
  const state = info?.state;
  return {
    ingressId: r.ingress_id,
    name: r.name,
    type: r.type,
    room: r.room_name,
    participantIdentity: info?.participantIdentity ?? '',
    url: info?.url ?? '',
    // Missing from LiveKit = deleted outside the Console.
    status: info ? (IngressState_Status[state?.status ?? 0] ?? 'ENDPOINT_INACTIVE') : 'MISSING',
    error: state?.error || null,
    createdBy: r.created_by_sub,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/**
 * P2-04. `ingress_items` ties an ingress to its project (LiveKit has no projects). The stream
 * key is returned once on create / rotate and never stored or logged (doc/06 §2.8).
 */
export class IngressService {
  constructor(
    private readonly db: Db,
    private readonly livekit: LiveKitAdapter,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private client(p: ProjectContext) {
    return this.livekit.ingress(p.connection);
  }

  private async rows(actor: Actor, p: ProjectContext, id?: string): Promise<Row[]> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        SELECT * FROM ingress_items WHERE project_id = ${p.id}
        ${id ? sql`AND ingress_id = ${id}` : sql``} ORDER BY created_at DESC`),
    );
    return res.rows;
  }

  async list(actor: Actor, p: ProjectContext): Promise<IngressDto[]> {
    await assertPermission(this.audit, actor, p.id, 'ingress:read', 'ingress.list');
    const rows = await this.rows(actor, p);
    if (rows.length === 0) return [];
    const live = await this.livekit.call(() => this.client(p).listIngress({}));
    const byId = new Map(live.map((i) => [i.ingressId, i]));
    return rows.map((r) => dto(r, byId.get(r.ingress_id)));
  }

  async create(
    actor: Actor,
    p: ProjectContext,
    raw: CreateIngressInput,
  ): Promise<IngressCreatedDto> {
    await assertPermission(this.audit, actor, p.id, 'ingress:write', 'ingress.create');
    const input = createIngressSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'ingress.create',
        target: { type: 'room', id: input.room },
        details: { ...input, url: input.url ? '[set]' : undefined },
      },
      () => this.createIn(actor, p, input),
    );
  }

  private async createIn(
    actor: Actor,
    p: ProjectContext,
    input: ReturnType<typeof createIngressSchema.parse>,
  ): Promise<IngressCreatedDto> {
    const info = await this.livekit.call(() =>
      this.client(p).createIngress(INPUT[input.type], {
        name: input.name,
        roomName: toLiveKitRoom(p, input.room),
        participantIdentity: input.participantIdentity,
        ...(input.participantName ? { participantName: input.participantName } : {}),
        ...(input.url ? { url: input.url } : {}),
        ...(input.enableTranscoding !== undefined
          ? { enableTranscoding: input.enableTranscoding }
          : {}),
      }),
    );
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        INSERT INTO ingress_items (ingress_id, project_id, name, type, room_name, created_by_sub)
        VALUES (${info.ingressId}, ${p.id}, ${input.name}, ${input.type}, ${input.room}, ${actor.sub})
        RETURNING *`),
    );
    return { ...dto(res.rows[0]!, info), streamKey: info.streamKey };
  }

  async remove(actor: Actor, p: ProjectContext, ingressId: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'ingress:write', 'ingress.delete', {
      type: 'ingress',
      id: ingressId,
    });
    const [row] = await this.rows(actor, p, ingressId);
    if (!row) throw notFound('Ingress');
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'ingress.delete',
        target: { type: 'ingress', id: ingressId },
      },
      async () => {
        await this.livekit
          .call(() => this.client(p).deleteIngress(ingressId))
          .catch((err: { kind?: string }) => {
            if (err.kind !== 'not-found') throw err; // already gone in LiveKit: just forget it
          });
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM ingress_items WHERE project_id = ${p.id} AND ingress_id = ${ingressId}`,
          ),
        );
      },
    );
  }

  /** New key: delete and re-create with the same settings (the old key stops working at once). */
  async rotate(actor: Actor, p: ProjectContext, ingressId: string): Promise<IngressCreatedDto> {
    await assertPermission(this.audit, actor, p.id, 'ingress:write', 'ingress.rotate', {
      type: 'ingress',
      id: ingressId,
    });
    const [row] = await this.rows(actor, p, ingressId);
    if (!row) throw notFound('Ingress');
    const [info] = await this.livekit.call(() => this.client(p).listIngress({ ingressId }));
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'ingress.rotate',
        target: { type: 'ingress', id: ingressId },
      },
      async () => {
        await this.livekit
          .call(() => this.client(p).deleteIngress(ingressId))
          .catch(() => undefined);
        await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM ingress_items WHERE project_id = ${p.id} AND ingress_id = ${ingressId}`,
          ),
        );
        return this.createIn(actor, p, {
          name: row.name,
          type: row.type,
          room: row.room_name,
          participantIdentity: info?.participantIdentity || `ingress-${row.name}`,
          ...(info?.participantName ? { participantName: info.participantName } : {}),
          ...(info?.url && row.type === 'url' ? { url: info.url } : {}),
        });
      },
    );
  }
}
