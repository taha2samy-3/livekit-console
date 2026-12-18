import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createIngressSchema,
  createTokenSchema,
  egressListQuerySchema,
  egressPresetInputSchema,
  legalHoldSchema,
  projectSlugSchema,
  recordingsQuerySchema,
  startEgressSchema,
  storageTargetInputSchema,
  webhookEventsQuerySchema,
} from '@lkc/shared';
import type { ProjectRegistry } from '../../services/projects.js';
import type { StorageService } from '../../services/storage.js';
import type { EgressService } from '../../services/egress.js';
import type { RecordingService } from '../../services/recordings.js';
import type { IngressService } from '../../services/ingress.js';
import type { TokenService } from '../../services/tokens.js';
import type { WebhookViewerService } from '../../services/webhookViewer.js';
import { requireActor } from '../auth-plugin.js';
import type { Db } from '../../db/client.js';
import { withIdempotency } from '../../services/idempotency.js';

export type MediaDeps = {
  storage: StorageService;
  egress: EgressService;
  recordings: RecordingService;
  ingress: IngressService;
  tokens: TokenService;
  webhooks: WebhookViewerService;
  /** For the Idempotency-Key store (IMP-056). */
  db: Db;
};

const projectParams = z.object({ project: projectSlugSchema });
const uuidParams = projectParams.extend({ id: z.uuid() });
/** LiveKit ids (EG_…, IN_…): short, no slashes. */
const lkIdParams = projectParams.extend({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

/** Phase 2 media routes (doc/09 §3). Same shape as api.ts: parse, resolve project, call a service. */
export async function mediaRoutes(
  app: FastifyInstance,
  d: MediaDeps & { registry: ProjectRegistry },
) {
  async function ctx<T extends z.ZodType>(req: FastifyRequest, schema: T) {
    const actor = requireActor(req);
    const params = schema.parse(req.params) as z.infer<T> & { project: string };
    const project = await d.registry.resolveForActor(actor, params.project);
    return { actor, project, params };
  }
  const base = '/api/v1/projects/:project';

  // ───── Storage targets ─────
  // Listing uses egress:read, not project:settings (doc/09): whoever starts a recording picks a
  // target by name. Only names and bucket are returned, never keys (IMP-030).
  app.get(`${base}/storage-targets`, { config: { permission: 'egress:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.storage.list(actor, project) };
  });
  app.post(
    `${base}/storage-targets`,
    { config: { permission: 'project:settings' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      const t = await d.storage.create(actor, project, storageTargetInputSchema.parse(req.body));
      return reply.status(201).send(t);
    },
  );
  app.delete(
    `${base}/storage-targets/:id`,
    { config: { permission: 'project:settings' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      await d.storage.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.put(
    `${base}/storage-targets/:id`,
    { config: { permission: 'project:settings' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      return d.storage.update(actor, project, params.id, storageTargetInputSchema.parse(req.body));
    },
  );
  app.post(
    `${base}/storage-targets/:id/test`,
    { config: { permission: 'project:settings' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      return d.storage.test(actor, project, params.id);
    },
  );

  // ───── Egress ─────
  app.get(`${base}/egress`, { config: { permission: 'egress:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.egress.list(actor, project, egressListQuerySchema.parse(req.query)) };
  });
  app.post(`${base}/egress`, { config: { permission: 'egress:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    const body = startEgressSchema.parse(req.body);
    const key = req.headers['idempotency-key'];
    const e = await withIdempotency(
      d.db,
      actor,
      project,
      typeof key === 'string' ? key : undefined,
      'egress.start',
      () => d.egress.start(actor, project, body),
    );
    return reply.status(201).send(e);
  });
  app.post(`${base}/egress/:id/stop`, { config: { permission: 'egress:write' } }, async (req) => {
    const { actor, project, params } = await ctx(req, lkIdParams);
    await d.egress.stop(actor, project, params.id);
    return { ok: true };
  });
  app.patch(
    `${base}/egress/:id/layout`,
    { config: { permission: 'egress:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      await d.egress.updateLayout(actor, project, params.id, req.body);
      return { ok: true };
    },
  );
  app.patch(
    `${base}/egress/:id/stream`,
    { config: { permission: 'egress:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      await d.egress.updateStream(actor, project, params.id, req.body);
      return { ok: true };
    },
  );
  app.put(`${base}/egress-presets/:id`, { config: { permission: 'egress:write' } }, async (req) => {
    const { actor, project, params } = await ctx(req, uuidParams);
    return d.egress.updatePreset(
      actor,
      project,
      params.id,
      egressPresetInputSchema.parse(req.body),
    );
  });
  app.get(`${base}/egress-presets`, { config: { permission: 'egress:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.egress.presets(actor, project) };
  });
  app.post(
    `${base}/egress-presets`,
    { config: { permission: 'egress:write' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      const p = await d.egress.createPreset(
        actor,
        project,
        egressPresetInputSchema.parse(req.body),
      );
      return reply.status(201).send(p);
    },
  );
  app.delete(
    `${base}/egress-presets/:id`,
    { config: { permission: 'egress:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      await d.egress.deletePreset(actor, project, params.id);
      return reply.status(204).send();
    },
  );

  // ───── Recordings ─────
  app.get(`${base}/recordings`, { config: { permission: 'recordings:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return {
      items: await d.recordings.list(actor, project, recordingsQuerySchema.parse(req.query)),
    };
  });
  app.post(
    `${base}/recordings/:id/url`,
    { config: { permission: 'recordings:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      const { purpose } = z
        .object({ purpose: z.enum(['play', 'download']).default('play') })
        .parse(req.body ?? {});
      return d.recordings.url(actor, project, params.id, purpose);
    },
  );
  app.patch(
    `${base}/recordings/:id`,
    { config: { permission: 'project:settings' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      const { legalHold } = legalHoldSchema.parse(req.body);
      return d.recordings.setLegalHold(actor, project, params.id, legalHold);
    },
  );
  app.delete(
    `${base}/recordings/:id`,
    { config: { permission: 'recordings:delete' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      await d.recordings.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );

  // ───── Ingress ─────
  app.get(`${base}/ingress`, { config: { permission: 'ingress:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.ingress.list(actor, project) };
  });
  app.post(`${base}/ingress`, { config: { permission: 'ingress:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    const i = await d.ingress.create(actor, project, createIngressSchema.parse(req.body));
    return reply.status(201).send(i);
  });
  app.delete(
    `${base}/ingress/:id`,
    { config: { permission: 'ingress:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      await d.ingress.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.post(
    `${base}/ingress/:id/rotate-key`,
    { config: { permission: 'ingress:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      return d.ingress.rotate(actor, project, params.id);
    },
  );

  // ───── Tokens and Playground ─────
  // doc/09 §1: tokens:create is limited to 30/min per actor.
  const tokenLimit = { max: 30, timeWindow: '1 minute' };
  app.post(
    `${base}/tokens`,
    { config: { permission: 'tokens:create', rateLimit: tokenLimit } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.tokens.create(actor, project, createTokenSchema.parse(req.body));
    },
  );
  app.post(
    `${base}/playground/token`,
    { config: { permission: 'tokens:create', rateLimit: tokenLimit } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.tokens.playground(actor, project, req.body);
    },
  );

  // ───── Webhooks viewer ─────
  app.get(`${base}/webhooks/events`, { config: { permission: 'webhooks:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return {
      items: await d.webhooks.list(actor, project, webhookEventsQuerySchema.parse(req.query)),
    };
  });
  app.get(
    `${base}/webhooks/events/:id`,
    { config: { permission: 'webhooks:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      return d.webhooks.get(actor, project, params.id);
    },
  );
  app.get(`${base}/webhooks/status`, { config: { permission: 'webhooks:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.webhooks.status(actor, project);
  });
  app.post(`${base}/webhooks/test`, { config: { permission: 'webhooks:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.webhooks.sendTest(actor, project);
  });
}
