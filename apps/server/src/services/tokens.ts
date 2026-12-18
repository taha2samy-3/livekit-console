import { sql } from 'drizzle-orm';
import {
  createTokenSchema,
  playgroundJoinSchema,
  type CreateTokenInput,
  type TokenDto,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { toLiveKitRoom } from './roomScope.js';

/** Default upper bound when the project sets none (`settings.tokens.maxTtlSeconds`). */
export const DEFAULT_MAX_TTL_SECONDS = 4 * 3600;
/** Playground tokens are for a quick look, not a session. */
const PLAYGROUND_TTL_SECONDS = 15 * 60;

/** Clients connect over WebSocket even when the Console reaches the API over HTTP. */
export const clientUrl = (url: string) => url.replace(/^http(s?):\/\//, 'ws$1://');

/**
 * P2-08 / P2-09. The room is always inside the project prefix (R6) and the TTL is capped by the
 * project. Only grants and TTL are audited: the token itself is shown once and never stored.
 */
export class TokenService {
  constructor(
    private readonly db: Db,
    private readonly livekit: LiveKitAdapter,
    private readonly audit: AuditWriter,
  ) {}

  private async maxTtl(actor: Actor, p: ProjectContext): Promise<number> {
    const res = await scoped(
      this.db,
      { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin },
      (tx) =>
        tx.execute<{ v: string | null }>(
          sql`SELECT settings->'tokens'->>'maxTtlSeconds' AS v FROM project_settings WHERE project_id = ${p.id}`,
        ),
    );
    const v = Number(res.rows[0]?.v ?? NaN);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_TTL_SECONDS;
  }

  async create(actor: Actor, p: ProjectContext, raw: CreateTokenInput): Promise<TokenDto> {
    await assertPermission(this.audit, actor, p.id, 'tokens:create', 'token.create');
    const input = createTokenSchema.parse(raw);
    // doc/06 §2.11: the identity is you; a custom identity needs project admin rights.
    if (input.identity !== actor.sub && !actor.permissions.has('project:settings'))
      throw new ServiceError(
        'permission-denied',
        'Forbidden',
        'Only project admins can issue tokens for another identity',
      );
    const max = await this.maxTtl(actor, p);
    if (input.ttlSeconds > max)
      throw new ServiceError(
        'validation',
        'Invalid request',
        `TTL is limited to ${max} seconds in this project`,
      );
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'token.create',
        target: { type: 'room', id: input.room },
        details: { identity: input.identity, ttlSeconds: input.ttlSeconds, grants: input.grants },
      },
      () =>
        this.sign(
          p,
          input.room,
          input.identity,
          input.ttlSeconds,
          input.grants,
          input.name,
          input.metadata,
        ),
    );
  }

  /** Playground: join as yourself; `observe` and `hidden` never publish (doc/06 §2.11). */
  async playground(actor: Actor, p: ProjectContext, raw: unknown): Promise<TokenDto> {
    await assertPermission(this.audit, actor, p.id, 'tokens:create', 'playground.join');
    const { room, mode } = playgroundJoinSchema.parse(raw);
    const grants = {
      canPublish: mode === 'publish',
      canPublishData: mode === 'publish',
      canSubscribe: true,
      hidden: mode !== 'publish',
    };
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'playground.join',
        target: { type: 'room', id: room },
        details: { mode },
      },
      () => this.sign(p, room, `console-${actor.sub}`, PLAYGROUND_TTL_SECONDS, grants, actor.name),
    );
  }

  private async sign(
    p: ProjectContext,
    room: string,
    identity: string,
    ttlSeconds: number,
    grants: {
      canPublish: boolean;
      canSubscribe: boolean;
      canPublishData: boolean;
      hidden: boolean;
    },
    name?: string,
    metadata?: string,
  ): Promise<TokenDto> {
    const token = await this.livekit.participantToken(p.connection, {
      identity,
      ttlSeconds,
      ...(name ? { name } : {}),
      ...(metadata ? { metadata } : {}),
      grant: { roomJoin: true, room: toLiveKitRoom(p, room), ...grants },
    });
    return {
      token,
      url: clientUrl(p.connection.url),
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }
}
