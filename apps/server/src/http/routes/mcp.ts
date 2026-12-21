import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { projectSlugSchema, type ProjectMcpDto } from '@lkc/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../../auth/actor.js';
import { buildMcpServer, type McpContext } from '../../mcp/server.js';
import { TOOLS } from '../../mcp/tools.js';
import { requireActor, type OidcPort } from '../auth-plugin.js';

export type McpRouteDeps = McpContext & {
  oidc: Pick<OidcPort, 'verifyBearer'>;
  publicUrl: string;
  issuer: string;
};

const projectParams = z.object({ project: projectSlugSchema });

/**
 * doc/10 §3: Streamable HTTP on /mcp, stateless (every POST carries its Bearer token), with the
 * Console as an OAuth 2.1 resource server and Keycloak as the authorization server (RFC 9728).
 */
export async function mcpRoutes(app: FastifyInstance, d: McpRouteDeps): Promise<void> {
  const base = d.publicUrl.replace(/\/+$/, '');
  const metadataUrl = `${base}/.well-known/oauth-protected-resource`;
  const metadata = {
    resource: `${base}/mcp`,
    authorization_servers: [d.issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ['openid'],
    resource_name: 'LiveKit Console MCP',
    resource_documentation: `${base}/docs/mcp`,
  };

  /** Project-scoped MCP overview for the GUI (/p/:project/mcp): status, URLs, and tool catalog. */
  app.get(
    '/api/v1/projects/:project/mcp',
    { config: { permission: 'rooms:read' } },
    async (req): Promise<ProjectMcpDto> => {
      const actor = requireActor(req);
      const { project: slug } = projectParams.parse(req.params);
      const project = await d.services.registry.resolveForActor(actor, slug);
      const [platform, proj] = await Promise.all([d.gate.platform(), d.gate.project(project)]);
      const effectiveEnabled = platform.enabled && proj.allowed;
      const effectiveWriteEnabled = effectiveEnabled && platform.writeEnabled && proj.writeAllowed;
      const features = d.services.rooms.features();
      return {
        endpoint: `${base}/mcp`,
        resourceMetadata: metadataUrl,
        issuer: d.issuer,
        platformEnabled: platform.enabled,
        platformWriteEnabled: platform.writeEnabled,
        projectAllowed: proj.allowed,
        projectWriteAllowed: proj.writeAllowed,
        effectiveEnabled,
        effectiveWriteEnabled,
        tools: TOOLS.map((t) => {
          const featureDisabled =
            (t.name === 'move_participant' && !features.participantMove) ||
            (t.name === 'perform_rpc' && !features.participantRpc);
          const hasPerm = t.permission === null || actor.permissions.has(t.permission);
          const kindAllowed = t.kind === 'read' ? effectiveEnabled : effectiveWriteEnabled;
          return {
            name: t.name,
            title: t.title,
            description: t.description,
            permission: t.permission,
            kind: t.kind,
            scoped: t.scoped,
            allowed: hasPerm && kindAllowed && !featureDisabled,
            ...(featureDisabled ? { featureDisabled: true } : {}),
          };
        }),
      };
    },
  );

  const unauthorized = (reply: FastifyReply, error?: string) =>
    reply
      .status(401)
      .header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${metadataUrl}"${error ? `, error="${error}"` : ''}`,
      )
      .type('application/json')
      .send({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Authentication required' },
        id: null,
      });

  // RFC 9728 §3: at the root, and at the path-suffixed form some clients probe first.
  app.get('/.well-known/oauth-protected-resource', async () => metadata);
  app.get('/.well-known/oauth-protected-resource/mcp', async () => metadata);

  app.post(
    '/mcp',
    { config: { permission: 'authenticated' } },
    async (req: FastifyRequest, reply) => {
      const platform = await d.gate.platform();
      if (!platform.enabled)
        return reply.status(503).send({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'MCP is turned off' },
          id: null,
        });

      const authz = req.headers.authorization;
      if (!authz?.startsWith('Bearer ')) return unauthorized(reply);
      let actor: Actor;
      try {
        // Every tool call through /mcp is audited as via=mcp, whichever client got the token.
        actor = {
          ...(await d.oidc.verifyBearer(authz.slice(7).trim(), { ip: req.ip, requestId: req.id })),
          via: 'mcp',
        };
      } catch {
        return unauthorized(reply, 'invalid_token');
      }
      req.actor = actor;

      const server = buildMcpServer(d, actor, platform.writeEnabled);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      reply.hijack();
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    },
  );

  // Stateless server: no standalone SSE stream and no session to delete (spec: 405).
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply
      .status(405)
      .header('Allow', 'POST')
      .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}
