import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Room, WebhookEvent } from '@livekit/protocol';
import type { WebhookEvent as SdkWebhookEvent } from 'livekit-server-sdk';
import type { WebhookEventDto, WebhookStatusDto } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { WebhookPipeline } from '../events/webhooks.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

/** A name LiveKit never sends: the pipeline stores it and skips history processing. */
export const TEST_EVENT = 'console_test';

type Row = {
  id: string;
  event_id: string;
  event: string;
  room_name: string | null;
  received_at: Date | string;
  processed_at: Date | string | null;
  error: string | null;
  payload?: unknown;
};

/** P2-10 Webhooks viewer: what arrived, whether it was processed, and a synthetic test event. */
export class WebhookViewerService {
  constructor(
    private readonly db: Db,
    private readonly pipeline: Pick<WebhookPipeline, 'ingest'>,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private dto(p: ProjectContext, r: Row): WebhookEventDto {
    return {
      id: r.id,
      eventId: r.event_id,
      event: r.event,
      room: r.room_name ? fromLiveKitRoom(p, r.room_name) : null,
      receivedAt: new Date(r.received_at).toISOString(),
      processedAt: r.processed_at ? new Date(r.processed_at).toISOString() : null,
      error: r.error,
      test: r.event === TEST_EVENT,
    };
  }

  async list(
    actor: Actor,
    p: ProjectContext,
    q: {
      event?: string | undefined;
      room?: string | undefined;
      errorsOnly: boolean;
      limit: number;
    },
  ): Promise<WebhookEventDto[]> {
    await assertPermission(this.audit, actor, p.id, 'webhooks:read', 'webhook.list');
    const conds = [sql`project_id = ${p.id}`, sql`received_at > now() - interval '30 days'`];
    if (q.event) conds.push(sql`event = ${q.event}`);
    if (q.room) conds.push(sql`room_name = ${toLiveKitRoom(p, q.room)}`);
    if (q.errorsOnly) conds.push(sql`error IS NOT NULL`);
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        SELECT id, event_id, event, room_name, received_at, processed_at, error FROM webhook_events
        WHERE ${sql.join(conds, sql` AND `)} ORDER BY received_at DESC, id DESC LIMIT ${q.limit}`),
    );
    return res.rows.map((r) => this.dto(p, r));
  }

  /** The raw JSON of one event, for the viewer's detail pane. */
  async get(
    actor: Actor,
    p: ProjectContext,
    id: string,
  ): Promise<WebhookEventDto & { payload: unknown }> {
    await assertPermission(this.audit, actor, p.id, 'webhooks:read', 'webhook.get');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<Row>(sql`
        SELECT id, event_id, event, room_name, received_at, processed_at, error, payload FROM webhook_events
        WHERE project_id = ${p.id} AND id = ${id}::uuid`),
    );
    const r = res.rows[0];
    if (!r) throw notFound('Webhook event');
    return { ...this.dto(p, r), payload: r.payload };
  }

  async status(actor: Actor, p: ProjectContext): Promise<WebhookStatusDto> {
    await assertPermission(this.audit, actor, p.id, 'webhooks:read', 'webhook.status');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ last: Date | string | null; n: string; errors: string }>(sql`
        SELECT (SELECT max(received_at) FROM webhook_events WHERE project_id = ${p.id}) AS last,
               count(*) AS n, count(*) FILTER (WHERE error IS NOT NULL) AS errors
        FROM webhook_events WHERE project_id = ${p.id} AND received_at > now() - interval '1 hour'`),
    );
    const r = res.rows[0];
    return {
      lastReceivedAt: r?.last ? new Date(r.last).toISOString() : null,
      lastHourCount: Number(r?.n ?? 0),
      lastHourErrors: Number(r?.errors ?? 0),
    };
  }

  /** Sends a synthetic event through the same pipeline (store, map to project, NOTIFY). */
  async sendTest(actor: Actor, p: ProjectContext): Promise<WebhookEventDto> {
    await assertPermission(this.audit, actor, p.id, 'webhooks:read', 'webhook.test');
    return audited(this.audit, { actor, projectId: p.id, action: 'webhook.test' }, async () => {
      const id = `TEST_${randomUUID()}`;
      const ev = new WebhookEvent({
        id,
        event: TEST_EVENT,
        room: new Room({ name: toLiveKitRoom(p, 'webhook-test') }),
        createdAt: BigInt(Math.floor(Date.now() / 1000)),
      });
      const result = await this.pipeline.ingest(p.connection.id, ev as unknown as SdkWebhookEvent, {
        id,
        event: TEST_EVENT,
        console_test: true,
        sent_by: actor.sub,
      });
      if (result.status !== 'stored') throw new Error(`test event was ${result.status}`);
      const res = await scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<Row>(sql`
          SELECT id, event_id, event, room_name, received_at, processed_at, error FROM webhook_events
          WHERE project_id = ${p.id} AND event_id = ${id}`),
      );
      return this.dto(p, res.rows[0]!);
    });
  }
}
