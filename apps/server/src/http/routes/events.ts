import { instruments } from '../../telemetry/index.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { projectSlugSchema } from '@lkc/shared';
import type { EventBus, LiveEvent } from '../../events/bus.js';
import type { WebhookPipeline } from '../../events/webhooks.js';
import type { EventsService } from '../../services/events.js';
import type { ProjectRegistry } from '../../services/projects.js';
import { ServiceError } from '../../services/errors.js';
import { requireActor } from '../auth-plugin.js';

const MAX_STREAMS_PER_USER = 5; // S16
const HEARTBEAT_MS = 15_000;

export type EventRouteDeps = {
  registry: ProjectRegistry;
  events: EventsService;
  bus: EventBus;
  webhooks: WebhookPipeline;
};

export async function eventRoutes(app: FastifyInstance, d: EventRouteDeps) {
  const openStreams = new Map<string, number>();

  // ───── SSE: /api/v1/projects/{p}/events/stream ─────
  app.get(
    '/api/v1/projects/:project/events/stream',
    { config: { permission: 'rooms:read' } },
    async (req, reply) => {
      const actor = requireActor(req);
      const { project: slug } = z.object({ project: projectSlugSchema }).parse(req.params);
      const project = await d.registry.resolveForActor(actor, slug);
      await d.events.assertCanStream(actor, project);

      const n = openStreams.get(actor.sub) ?? 0;
      if (n >= MAX_STREAMS_PER_USER)
        throw new ServiceError('rate-limited', 'Too many requests', 'Too many open streams');
      openStreams.set(actor.sub, n + 1);

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const send = (e: LiveEvent) =>
        res.write(
          `id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify({ ...e.data, at: e.at })}\n\n`,
        );
      res.write('retry: 3000\n\n');

      const lastId = req.headers['last-event-id'];
      if (typeof lastId === 'string')
        for (const e of await d.events.replay(actor, project, lastId)) send(e);

      instruments.sseConnections.add(1);
      const unsubscribe = d.bus.subscribe(project.id, send);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
      req.raw.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        instruments.sseConnections.add(-1);
        const left = (openStreams.get(actor.sub) ?? 1) - 1;
        if (left <= 0) openStreams.delete(actor.sub);
        else openStreams.set(actor.sub, left);
      });
    },
  );

  // ───── Webhooks from LiveKit (internal only, not exposed by the Ingress) ─────
  await app.register(async (scope) => {
    scope.addContentTypeParser(
      ['application/webhook+json', 'application/json'],
      { parseAs: 'string', bodyLimit: 1024 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post('/webhooks/livekit/:connectionId', async (req, reply) => {
      const { connectionId } = req.params as { connectionId: string };
      if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return reply.status(404).send();
      const result = await d.webhooks.receive(
        connectionId,
        req.body as string,
        req.headers.authorization,
      );
      instruments.webhooksReceived.add(1, { status: result.status });
      switch (result.status) {
        case 'unknown-connection':
          return reply.status(404).send();
        case 'invalid-signature':
          return reply.status(401).send();
        default:
          return reply.status(200).send({ ok: true });
      }
    });
  });
}
