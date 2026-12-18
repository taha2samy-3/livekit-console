import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  agentDefinitionInputSchema,
  createDispatchSchema,
  dispatchRuleInputSchema,
  explorerQuerySchema,
  inboundTrunkInputSchema,
  outboundCallSchema,
  outboundTrunkInputSchema,
  projectSlugSchema,
  roomNameSchema,
  savedViewInputSchema,
  sipCallsQuerySchema,
  type TestCallStep,
} from '@lkc/shared';
import type { ProjectRegistry } from '../../services/projects.js';
import type { SipService } from '../../services/sip.js';
import type { AgentService } from '../../services/agents.js';
import type { WideEventService } from '../../services/wideEvents.js';
import type { SettingsService } from '../../services/settings.js';
import { requireActor } from '../auth-plugin.js';

export type OpsDeps = {
  sip: SipService;
  agents: AgentService;
  wideEvents: WideEventService;
  settings: SettingsService;
  /** "Open trace" link template for every signed-in user (no secrets in it). */
  traceLink: () => Promise<string | null>;
  /** Platform → Telemetry → Test export. Returns the test trace id. */
  testExport: () => Promise<{ traceId: string }>;
};

const projectParams = z.object({ project: projectSlugSchema });
const uuidParams = projectParams.extend({ id: z.uuid() });
/** LiveKit SIP ids (ST_…, SDR_…) and dispatch ids (AD_…). */
const lkIdParams = projectParams.extend({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const tailQuery = z.object({
  room: roomNameSchema.optional(),
  identity: z.string().max(256).optional(),
  after: z.iso.datetime().optional(),
});

/** Phase 2 operations routes (doc/09 §3): SIP, agents, Event Log, settings, telemetry. */
export async function opsRoutes(app: FastifyInstance, d: OpsDeps & { registry: ProjectRegistry }) {
  async function ctx<T extends z.ZodType>(req: FastifyRequest, schema: T) {
    const actor = requireActor(req);
    const params = schema.parse(req.params) as z.infer<T> & { project: string };
    const project = await d.registry.resolveForActor(actor, params.project);
    return { actor, project, params };
  }
  const base = '/api/v1/projects/:project';

  // ───── SIP (P2-06, P2-07) ─────
  app.get(`${base}/sip/trunks`, { config: { permission: 'sip:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.sip.listTrunks(actor, project) };
  });
  app.post(
    `${base}/sip/trunks/inbound`,
    { config: { permission: 'sip:write' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      return reply
        .status(201)
        .send(await d.sip.createInbound(actor, project, inboundTrunkInputSchema.parse(req.body)));
    },
  );
  app.post(
    `${base}/sip/trunks/outbound`,
    { config: { permission: 'sip:write' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      return reply
        .status(201)
        .send(await d.sip.createOutbound(actor, project, outboundTrunkInputSchema.parse(req.body)));
    },
  );
  app.delete(
    `${base}/sip/trunks/:id`,
    { config: { permission: 'sip:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      await d.sip.deleteTrunk(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.get(`${base}/sip/rules`, { config: { permission: 'sip:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.sip.listRules(actor, project) };
  });
  app.post(`${base}/sip/rules`, { config: { permission: 'sip:write' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.sip.createRule(actor, project, dispatchRuleInputSchema.parse(req.body)));
  });
  app.delete(
    `${base}/sip/rules/:id`,
    { config: { permission: 'sip:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      await d.sip.deleteRule(actor, project, params.id);
      return reply.status(204).send();
    },
  );
  app.get(`${base}/sip/calls`, { config: { permission: 'sip:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.sip.listCalls(actor, project, sipCallsQuerySchema.parse(req.query)) };
  });
  app.post(`${base}/sip/calls`, { config: { permission: 'sip:call' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.sip.call(actor, project, outboundCallSchema.parse(req.body)));
  });
  app.post(`${base}/sip/transfer`, { config: { permission: 'sip:call' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    await d.sip.transfer(actor, project, req.body);
    return { ok: true };
  });
  // Test call wizard: POST that answers with an SSE stream of steps (doc/06 §2.9).
  app.post(`${base}/sip/test-call`, { config: { permission: 'sip:call' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    await d.sip.assertCanTestCall(actor, project);
    const ac = new AbortController();
    req.raw.on('close', () => ac.abort());
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': req.id,
    });
    const emit = (s: TestCallStep) => res.write(`event: step\ndata: ${JSON.stringify(s)}\n\n`);
    try {
      await d.sip.testCall(actor, project, req.body, emit, ac.signal);
      res.write('event: done\ndata: {}\n\n');
    } catch (err) {
      const e = err as { title?: string; detail?: string; message?: string };
      res.write(
        `event: error\ndata: ${JSON.stringify({ detail: e.detail ?? e.title ?? 'Test failed' })}\n\n`,
      );
    }
    res.end();
  });

  // ───── Agents (P2-08 in doc/20, doc/06 §2.10) ─────
  app.get(`${base}/agents/active`, { config: { permission: 'agents:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.agents.active(actor, project) };
  });
  app.get(`${base}/agents/dispatches`, { config: { permission: 'agents:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    const { room } = z.object({ room: roomNameSchema.optional() }).parse(req.query);
    return { items: await d.agents.dispatches(actor, project, room) };
  });
  app.post(
    `${base}/agents/dispatches`,
    { config: { permission: 'agents:dispatch' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      return reply
        .status(201)
        .send(await d.agents.dispatch(actor, project, createDispatchSchema.parse(req.body)));
    },
  );
  app.delete(
    `${base}/agents/dispatches/:id`,
    { config: { permission: 'agents:dispatch' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, lkIdParams);
      const { room } = z.object({ room: roomNameSchema }).parse(req.query);
      await d.agents.deleteDispatch(actor, project, room, params.id);
      return reply.status(204).send();
    },
  );
  app.get(`${base}/agents/definitions`, { config: { permission: 'agents:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.agents.definitions(actor, project) };
  });
  app.post(
    `${base}/agents/definitions`,
    { config: { permission: 'project:settings' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      return reply
        .status(201)
        .send(
          await d.agents.createDefinition(
            actor,
            project,
            agentDefinitionInputSchema.parse(req.body),
          ),
        );
    },
  );
  app.delete(
    `${base}/agents/definitions/:id`,
    { config: { permission: 'project:settings' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      await d.agents.deleteDefinition(actor, project, params.id);
      return reply.status(204).send();
    },
  );

  // ───── Event Log Explorer (P2-12) ─────
  // console.* types additionally need audit:read; the service checks per type.
  app.post(`${base}/wide-events/query`, { config: { permission: 'events:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.wideEvents.query(actor, project, explorerQuerySchema.parse(req.body));
  });
  app.get(`${base}/wide-events/tail`, { config: { permission: 'events:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.wideEvents.tail(actor, project, tailQuery.parse(req.query)) };
  });
  app.get(`${base}/wide-events/:id`, { config: { permission: 'events:read' } }, async (req) => {
    const { actor, project, params } = await ctx(req, uuidParams);
    return d.wideEvents.get(actor, project, params.id);
  });
  app.get(`${base}/saved-views`, { config: { permission: 'events:read' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return { items: await d.wideEvents.views(actor, project) };
  });
  app.post(`${base}/saved-views`, { config: { permission: 'events:read' } }, async (req, reply) => {
    const { actor, project } = await ctx(req, projectParams);
    return reply
      .status(201)
      .send(await d.wideEvents.saveView(actor, project, savedViewInputSchema.parse(req.body)));
  });
  app.delete(
    `${base}/saved-views/:id`,
    { config: { permission: 'events:read' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, uuidParams);
      await d.wideEvents.deleteView(actor, project, params.id);
      return reply.status(204).send();
    },
  );

  // ───── Project settings (P2-16) and telemetry (P2-13) ─────
  app.get(`${base}/settings`, { config: { permission: 'project:settings' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.settings.get(actor, project);
  });
  app.put(`${base}/settings`, { config: { permission: 'project:settings' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.settings.put(actor, project, req.body as never);
  });
  app.get(`${base}/telemetry`, { config: { permission: 'telemetry:settings' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.settings.projectTelemetry(actor, project);
  });
  app.put(`${base}/telemetry`, { config: { permission: 'telemetry:settings' } }, async (req) => {
    const { actor, project } = await ctx(req, projectParams);
    return d.settings.setProjectTelemetry(actor, project, req.body);
  });
  app.post(
    `${base}/telemetry/reexport`,
    { config: { permission: 'telemetry:settings' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      await d.settings.reexport(actor, project, req.body);
      return { ok: true };
    },
  );
  app.get(
    '/api/v1/telemetry/trace-link',
    { config: { permission: 'authenticated' } },
    async (req) => {
      requireActor(req);
      return { template: await d.traceLink() };
    },
  );
  app.get('/api/v1/platform/telemetry', { config: { permission: 'platform:admin' } }, async (req) =>
    d.settings.platformTelemetry(requireActor(req)),
  );
  app.put('/api/v1/platform/telemetry', { config: { permission: 'platform:admin' } }, async (req) =>
    d.settings.setPlatformTelemetry(requireActor(req), req.body),
  );
  app.get(
    '/api/v1/platform/telemetry/status',
    { config: { permission: 'platform:admin' } },
    async (req) => ({
      items: await d.settings.exportStatus(requireActor(req)),
    }),
  );
  app.post(
    '/api/v1/platform/telemetry/test',
    { config: { permission: 'platform:admin' } },
    async (req) => {
      await d.settings.platformTelemetry(requireActor(req)); // permission check + audit on deny
      try {
        return { ok: true, ...(await d.testExport()) };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  );
}
