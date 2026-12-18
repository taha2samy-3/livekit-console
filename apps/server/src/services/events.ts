import { sql } from 'drizzle-orm';
import { WebhookEvent } from 'livekit-server-sdk';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { LiveEvent } from '../events/bus.js';
import { LIVE_EVENT_TYPE, liveEventData } from '../events/webhooks.js';
import type { AuditWriter } from './audit.js';
import { assertPermission } from './authz.js';
import type { ProjectContext } from './projects.js';

/** Live events for the SSE stream (doc/09 §3). */
export class EventsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
  ) {}

  async assertCanStream(actor: Actor, p: ProjectContext): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'rooms:read', 'events.stream');
  }

  /** Last-Event-ID replay: events after `lastId` from the last 5 minutes, read through RLS. */
  async replay(actor: Actor, p: ProjectContext, lastId: string): Promise<LiveEvent[]> {
    await this.assertCanStream(actor, p);
    if (!/^[0-9a-f-]{36}$/i.test(lastId)) return [];
    const scope = { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
    const rows = await scoped(this.db, scope, (tx) =>
      tx.execute<{ id: string; event: string; payload: unknown; received_at: Date }>(sql`
        SELECT id, event, payload, received_at FROM webhook_events
        WHERE project_id = ${p.id} AND id > ${lastId}::uuid AND received_at > now() - interval '5 minutes'
        ORDER BY id LIMIT 500`),
    );
    const out: LiveEvent[] = [];
    for (const r of rows.rows) {
      const type = LIVE_EVENT_TYPE[r.event];
      if (!type) continue;
      const e = WebhookEvent.fromJson(r.payload as never, { ignoreUnknownFields: true });
      out.push({
        id: r.id,
        projectId: p.id,
        type,
        at: new Date(r.received_at).toISOString(),
        data: liveEventData(e, p),
      });
    }
    return out;
  }
}
