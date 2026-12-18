import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  identitySchema,
  projectSlugSchema,
  roomNameSchema,
  type AlertRuleInput,
  type AutomationInput,
  type ChannelInput,
  type ListViewInput,
} from '@lkc/shared';
import type { AlertService } from '../../services/alerts.js';
import type { AutomationService } from '../../services/automations.js';
import type { ListViewService } from '../../services/listViews.js';
import type { ChannelService } from '../../services/notify.js';
import type { PlatformSettingsService } from '../../services/platformSettings.js';
import type { ProjectRegistry } from '../../services/projects.js';
import type { RoomService } from '../../services/rooms.js';
import { requireActor } from '../auth-plugin.js';

export type Phase3Deps = {
  automations: AutomationService;
  alerts: AlertService;
  channels: ChannelService;
  listViews: ListViewService;
  platformSettings: PlatformSettingsService;
  rooms: RoomService;
};

const projectParams = z.object({ project: projectSlugSchema });
const idParams = projectParams.extend({ id: z.uuid() });
const scopeParams = projectParams.extend({ scope: z.string().max(32) });
const scopeIdParams = scopeParams.extend({ id: z.uuid() });
const participantParams = projectParams.extend({ room: roomNameSchema, identity: identitySchema });

/** Phase 3 routes (doc/22): automations, alerts, channels, saved list views, move/RPC, MCP switches. */
export async function phase3Routes(
  app: FastifyInstance,
  d: Phase3Deps & { registry: ProjectRegistry },
) {
  async function ctx<T extends z.ZodType>(req: FastifyRequest, schema: T) {
    const actor = requireActor(req);
    const params = schema.parse(req.params) as z.infer<T> & { project: string };
    const project = await d.registry.resolveForActor(actor, params.project);
    return { actor, project, params };
  }
  const base = '/api/v1/projects/:project';

  // ───── Automations (P3-04) ─────
  app.get(`${base}/automations`, { config: { permission: 'automations:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.automations.list(actor, project) };
  });
  app.post(
    `${base}/automations`,
    { config: { permission: 'automations:write' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      return reply
        .status(201)
        .send(await d.automations.create(actor, project, req.body as AutomationInput));
    },
  );
  app.put(
    `${base}/automations/:id`,
    { config: { permission: 'automations:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, idParams);
      return d.automations.update(actor, project, params.id, req.body as AutomationInput);
    },
  );
  app.delete(
    `${base}/automations/:id`,
    { config: { permission: 'automations:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, idParams);
      await d.automations.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.get(
    `${base}/automations/:id/runs`,
    { config: { permission: 'automations:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, idParams);
      return { items: await d.automations.runs(actor, project, params.id) };
    },
  );

  // ───── Notification channels and alerts (P3-05) ─────
  app.get(`${base}/channels`, { config: { permission: 'alerts:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.channels.list(actor, project) };
  });
  app.post(`${base}/channels`, { config: { permission: 'alerts:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.channels.create(actor, project, req.body as ChannelInput));
  });
  app.delete(
    `${base}/channels/:id`,
    { config: { permission: 'alerts:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, idParams);
      await d.channels.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.post(`${base}/channels/:id/test`, { config: { permission: 'alerts:write' } }, async (req) => {
    const { actor, project, params } = await ctx(req, idParams);
    return d.channels.test(actor, project, params.id);
  });
  app.get(`${base}/alerts`, { config: { permission: 'alerts:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.alerts.list(actor, project) };
  });
  app.post(`${base}/alerts`, { config: { permission: 'alerts:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.alerts.create(actor, project, req.body as AlertRuleInput));
  });
  app.put(`${base}/alerts/:id`, { config: { permission: 'alerts:write' } }, async (req) => {
    const { actor, project, params } = await ctx(req, idParams);
    return d.alerts.update(actor, project, params.id, req.body as AlertRuleInput);
  });
  app.delete(
    `${base}/alerts/:id`,
    { config: { permission: 'alerts:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, idParams);
      await d.alerts.remove(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.get(`${base}/alert-events`, { config: { permission: 'alerts:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.alerts.events(actor, project) };
  });

  // ───── Saved views on list pages (P3-09); the permission depends on the page ─────
  app.get(`${base}/views/:scope`, { config: { permission: 'rooms:read' } }, async (req) => {
    const { actor, project, params } = await ctx(req, scopeParams);
    return { items: await d.listViews.list(actor, project, params.scope) };
  });
  app.post(`${base}/views/:scope`, { config: { permission: 'rooms:read' } }, async (req, reply) => {
    const { actor, project, params } = await ctx(req, scopeParams);
    return reply
      .status(201)
      .send(await d.listViews.save(actor, project, params.scope, req.body as ListViewInput));
  });
  app.delete(
    `${base}/views/:scope/:id`,
    { config: { permission: 'rooms:read' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, scopeIdParams);
      await d.listViews.remove(actor, project, params.scope, params.id);
      return reply.status(204).send();
    },
  );

  // ───── Participant move / forward / RPC (P3-08, feature flags) ─────
  app.post(
    `${base}/rooms/:room/participants/:identity/move`,
    { config: { permission: 'participants:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, participantParams);
      await d.rooms.moveParticipant(actor, project, params.room, params.identity, req.body);
      return reply.status(204).send();
    },
  );
  app.post(
    `${base}/rooms/:room/participants/:identity/rpc`,
    { config: { permission: 'participants:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, participantParams);
      return d.rooms.performRpc(actor, project, params.room, params.identity, req.body);
    },
  );
  app.get('/api/v1/features', { config: { permission: 'authenticated' } }, async (req) => {
    requireActor(req);
    return d.rooms.features();
  });

  // ───── MCP switches (doc/10 §5) ─────
  app.get('/api/v1/platform/mcp', { config: { permission: 'platform:admin' } }, async (req) =>
    d.platformSettings.mcpStatus(requireActor(req)),
  );
  app.put('/api/v1/platform/mcp', { config: { permission: 'platform:admin' } }, async (req) =>
    d.platformSettings.setMcp(requireActor(req), req.body),
  );
}
