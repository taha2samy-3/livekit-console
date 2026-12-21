import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { flowSlugSchema, projectSlugSchema, type CreateFlowInput } from '@lkc/shared';
import type { FlowService } from '../../services/flows.js';
import type { ProjectRegistry } from '../../services/projects.js';
import { requireActor } from '../auth-plugin.js';

export type FlowDeps = { flows: FlowService };

const projectParams = z.object({ project: projectSlugSchema });
const flowParams = projectParams.extend({ slug: flowSlugSchema });
const runParams = flowParams.extend({ runId: z.uuid() });

/** AI Flow Builder & crash-recovery checkpointing routes (doc/15, ADR-009, ADR-018). */
export async function flowRoutes(
  app: FastifyInstance,
  d: FlowDeps & { registry: ProjectRegistry },
) {
  async function ctx<T extends z.ZodType>(req: FastifyRequest, schema: T) {
    const actor = requireActor(req);
    const params = schema.parse(req.params) as z.infer<T> & { project: string };
    const project = await d.registry.resolveForActor(actor, params.project);
    return { actor, project, params };
  }
  const base = '/api/v1/projects/:project/flows';

  app.get(base, { config: { permission: 'flows:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.flows.list(actor, project) };
  });
  app.post(base, { config: { permission: 'flows:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.flows.create(actor, project, req.body as CreateFlowInput));
  });
  app.get(`${base}/:slug`, { config: { permission: 'flows:read' } }, async (req) => {
    const { actor, project, params } = await ctx(req, flowParams);
    return d.flows.getVersions(actor, project, params.slug);
  });
  app.put(`${base}/:slug/draft`, { config: { permission: 'flows:write' } }, async (req) => {
    const { actor, project, params } = await ctx(req, flowParams);
    return d.flows.saveDraft(actor, project, params.slug, req.body);
  });
  app.post(`${base}/:slug/publish`, { config: { permission: 'flows:publish' } }, async (req) => {
    const { actor, project, params } = await ctx(req, flowParams);
    return d.flows.publish(actor, project, params.slug, req.body);
  });
  app.delete(`${base}/:slug`, { config: { permission: 'flows:write' } }, async (req, reply) => {
    const { actor, project, params } = await ctx(req, flowParams);
    await d.flows.deleteFlow(actor, project, params.slug);
    return reply.status(204).send();
  });

  // Runs & crash-recovery checkpointing
  app.get(`${base}/:slug/runs`, { config: { permission: 'flows:read' } }, async (req) => {
    const { actor, project, params } = await ctx(req, flowParams);
    return { items: await d.flows.listRuns(actor, project, params.slug) };
  });
  app.post(`${base}/:slug/runs`, { config: { permission: 'flows:write' } }, async (req, reply) => {
    const { actor, project, params } = await ctx(req, flowParams);
    return reply.status(201).send(await d.flows.startRun(actor, project, params.slug, req.body));
  });
  app.get(`${base}/:slug/runs/:runId`, { config: { permission: 'flows:read' } }, async (req) => {
    const { actor, project, params } = await ctx(req, runParams);
    return d.flows.getRunDetail(actor, project, params.slug, params.runId);
  });
  app.post(
    `${base}/:slug/runs/:runId/checkpoint`,
    { config: { permission: 'flows:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, runParams);
      return d.flows.recordCheckpoint(actor, project, params.slug, params.runId, req.body);
    },
  );
  app.post(
    `${base}/:slug/runs/:runId/resume`,
    { config: { permission: 'flows:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, runParams);
      return d.flows.resumeRun(actor, project, params.slug, params.runId, req.body);
    },
  );
}
