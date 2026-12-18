import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  auditQuerySchema,
  createRoomSchema,
  identitySchema,
  exportFormatSchema,
  muteTrackSchema,
  projectSlugSchema,
  roomNameSchema,
  seriesQuerySchema,
  sessionsQuerySchema,
  whereIsQuerySchema,
  trackSidSchema,
  updateParticipantSchema,
  updateRoomMetadataSchema,
  type MeResponse,
} from '@lkc/shared';
import type { ProjectRegistry } from '../../services/projects.js';
import type { RoomService } from '../../services/rooms.js';
import type { AuditLogService } from '../../services/auditLog.js';
import type { WhereIsService } from '../../services/whereIs.js';
import type { OverviewService } from '../../services/overview.js';
import type { PlatformService } from '../../services/platform.js';
import type { SessionService } from '../../services/sessions.js';
import { requireActor } from '../auth-plugin.js';

export type ApiDeps = {
  registry: ProjectRegistry;
  rooms: RoomService;
  history: SessionService;
  auditLog: AuditLogService;
  whereIs: WhereIsService;
  overview: OverviewService;
  platform: PlatformService;
};

const projectParams = z.object({ project: projectSlugSchema });
const roomParams = projectParams.extend({ room: roomNameSchema });
const sessionParams = projectParams.extend({ id: z.string().max(64) });
const participantParams = roomParams.extend({ identity: identitySchema });
const trackParams = participantParams.extend({ trackSid: trackSidSchema });

/**
 * REST /api/v1 (doc/09). Routes only parse input, resolve the actor and project, and call a
 * service (R2). Project resolution returns 404 for non-members before any service is reached.
 */
export async function apiRoutes(app: FastifyInstance, d: ApiDeps) {
  async function ctx<T extends z.ZodType>(req: FastifyRequest, schema: T) {
    const actor = requireActor(req);
    const params = schema.parse(req.params) as z.infer<T> & { project: string };
    const project = await d.registry.resolveForActor(actor, params.project);
    return { actor, project, params };
  }

  app.get(
    '/api/v1/me',
    { config: { permission: 'authenticated' } },
    async (req): Promise<MeResponse> => {
      const actor = requireActor(req);
      const projects = await d.registry.listForActor(actor);
      return {
        sub: actor.sub,
        name: actor.name,
        ...(actor.email ? { email: actor.email } : {}),
        roles: actor.roles,
        permissions: [...actor.permissions].sort(),
        projects: projects.map((p) => ({
          slug: p.slug,
          name: p.name,
          roomPrefix: p.roomPrefix,
          connection: {
            id: p.connection.id,
            name: p.connection.name,
            status: p.connection.status,
            lastWebhookAt: p.connection.lastWebhookAt?.toISOString() ?? null,
          },
        })),
        isPlatformAdmin: actor.isPlatformAdmin,
        // Bearer callers have no session and need no CSRF token.
        csrfToken: req.authSession?.row.csrfToken ?? '',
        sessionExpiresAt: (req.authSession?.row.expiresAt ?? new Date()).toISOString(),
      };
    },
  );

  // ───── Sessions (history) ─────
  app.get(
    '/api/v1/projects/:project/sessions',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.history.list(actor, project, sessionsQuerySchema.parse(req.query));
    },
  );

  app.get(
    '/api/v1/projects/:project/sessions/:id',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, sessionParams);
      return d.history.get(actor, project, params.id);
    },
  );

  app.get(
    '/api/v1/projects/:project/sessions/:id/export',
    { config: { permission: 'rooms:read' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, sessionParams);
      const { format } = z.object({ format: exportFormatSchema.default('json') }).parse(req.query);
      const out = await d.history.export(actor, project, params.id, format);
      return reply
        .header('content-type', out.contentType)
        .header('content-disposition', `attachment; filename="${out.filename}"`)
        .send(out.body);
    },
  );

  // ───── Platform (platform-admin only) ─────
  app.get(
    '/api/v1/platform/connections',
    { config: { permission: 'platform:admin' } },
    async (req) => ({
      items: await d.platform.connections(requireActor(req)),
    }),
  );
  app.get(
    '/api/v1/platform/projects',
    { config: { permission: 'platform:admin' } },
    async (req) => ({
      items: await d.platform.projects(requireActor(req)),
    }),
  );
  app.get('/api/v1/platform/health', { config: { permission: 'platform:admin' } }, async (req) =>
    d.platform.health(requireActor(req)),
  );
  app.post(
    '/api/v1/platform/connections/:id/test',
    { config: { permission: 'platform:admin' } },
    async (req) => {
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      return d.platform.testConnection(requireActor(req), id);
    },
  );

  // ───── Overview ─────
  app.get(
    '/api/v1/projects/:project/overview',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.overview.get(actor, project);
    },
  );

  app.get(
    '/api/v1/projects/:project/overview/series',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.overview.series(actor, project, seriesQuerySchema.parse(req.query).range);
    },
  );

  // ───── Where is… ─────
  app.get(
    '/api/v1/projects/:project/whereis',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.whereIs.search(actor, project, whereIsQuerySchema.parse(req.query).q);
    },
  );

  // ───── Audit log ─────
  app.get(
    '/api/v1/projects/:project/audit',
    { config: { permission: 'audit:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return d.auditLog.list(actor, project, auditQuerySchema.parse(req.query));
    },
  );

  app.get(
    '/api/v1/projects/:project/audit/export',
    { config: { permission: 'audit:read' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      const { format, ...filter } = auditQuerySchema
        .extend({ format: exportFormatSchema.default('csv') })
        .parse(req.query);
      const out = await d.auditLog.export(actor, project, filter, format);
      return reply
        .header('content-type', out.contentType)
        .header('content-disposition', `attachment; filename="${out.filename}"`)
        .send(out.body);
    },
  );

  // ───── Rooms ─────
  app.get(
    '/api/v1/projects/:project/rooms',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project } = await ctx(req, projectParams);
      return { items: await d.rooms.list(actor, project), nextCursor: null };
    },
  );

  app.post(
    '/api/v1/projects/:project/rooms',
    { config: { permission: 'rooms:write' } },
    async (req, reply) => {
      const { actor, project } = await ctx(req, projectParams);
      const room = await d.rooms.create(actor, project, createRoomSchema.parse(req.body));
      return reply.status(201).send(room);
    },
  );

  app.get(
    '/api/v1/projects/:project/rooms/:room',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, roomParams);
      return d.rooms.get(actor, project, params.room);
    },
  );

  app.delete(
    '/api/v1/projects/:project/rooms/:room',
    { config: { permission: 'rooms:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, roomParams);
      await d.rooms.end(actor, project, params.room);
      return reply.status(204).send();
    },
  );

  app.patch(
    '/api/v1/projects/:project/rooms/:room/metadata',
    { config: { permission: 'rooms:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, roomParams);
      return d.rooms.updateMetadata(
        actor,
        project,
        params.room,
        updateRoomMetadataSchema.parse(req.body).metadata,
      );
    },
  );

  // ───── Participants ─────
  app.get(
    '/api/v1/projects/:project/rooms/:room/participants',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, roomParams);
      return {
        items: await d.rooms.listParticipants(actor, project, params.room),
        nextCursor: null,
      };
    },
  );

  app.get(
    '/api/v1/projects/:project/rooms/:room/participants/:identity',
    { config: { permission: 'rooms:read' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, participantParams);
      return d.rooms.getParticipant(actor, project, params.room, params.identity);
    },
  );

  app.delete(
    '/api/v1/projects/:project/rooms/:room/participants/:identity',
    { config: { permission: 'participants:write' } },
    async (req, reply) => {
      const { actor, project, params } = await ctx(req, participantParams);
      await d.rooms.removeParticipant(actor, project, params.room, params.identity);
      return reply.status(204).send();
    },
  );

  app.patch(
    '/api/v1/projects/:project/rooms/:room/participants/:identity',
    { config: { permission: 'participants:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, participantParams);
      return d.rooms.updateParticipant(
        actor,
        project,
        params.room,
        params.identity,
        updateParticipantSchema.parse(req.body),
      );
    },
  );

  app.post(
    '/api/v1/projects/:project/rooms/:room/participants/:identity/tracks/:trackSid/mute',
    { config: { permission: 'participants:write' } },
    async (req) => {
      const { actor, project, params } = await ctx(req, trackParams);
      const { muted } = muteTrackSchema.parse(req.body);
      return d.rooms.muteTrack(
        actor,
        project,
        params.room,
        params.identity,
        params.trackSid,
        muted,
      );
    },
  );
}
