import { and, eq, gt, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { authSessions, usersSeen } from '../db/schema.js';
import { randomId, type Sealer } from './crypto.js';
import type { OidcTokens } from './oidc.js';

export type SessionRow = typeof authSessions.$inferSelect;
export type LoadedSession = { row: SessionRow; tokens: OidcTokens };

/**
 * Server-side sessions (doc/02 §4). The cookie holds only the random id; tokens live in Postgres,
 * encrypted with AES-256-GCM and bound (AAD) to their session id.
 */
export class SessionStore {
  constructor(
    private readonly db: Db,
    private readonly sealer: Sealer,
    private readonly idleMs: number,
    private readonly absoluteMs: number,
  ) {}

  async create(input: {
    sub: string;
    kcSid?: string;
    tokens: OidcTokens;
    ip?: string;
    userAgent?: string;
    profile: { name?: string; email?: string };
  }): Promise<SessionRow> {
    const id = randomId(32);
    const now = new Date();
    const [row] = await this.db
      .insert(authSessions)
      .values({
        id,
        sub: input.sub,
        kcSid: input.kcSid ?? null,
        tokensEnc: this.sealer.seal(JSON.stringify(input.tokens), id),
        csrfToken: randomId(32),
        createdAt: now,
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + this.absoluteMs),
        ip: input.ip ?? null,
        userAgent: input.userAgent?.slice(0, 512) ?? null,
      })
      .returning();
    await this.db
      .insert(usersSeen)
      .values({
        sub: input.sub,
        displayName: input.profile.name ?? null,
        email: input.profile.email ?? null,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: usersSeen.sub,
        set: {
          displayName: input.profile.name ?? null,
          email: input.profile.email ?? null,
          lastSeenAt: now,
          disabledAt: null,
        },
      });
    return row!;
  }

  /** Returns the session if it exists and has not hit the idle or absolute timeout. */
  async load(id: string): Promise<LoadedSession | null> {
    const now = new Date();
    const [row] = await this.db
      .select()
      .from(authSessions)
      .where(
        and(
          eq(authSessions.id, id),
          gt(authSessions.expiresAt, now),
          gt(authSessions.lastUsedAt, new Date(now.getTime() - this.idleMs)),
        ),
      );
    if (!row) return null;
    try {
      const tokens = JSON.parse(
        this.sealer.open(row.tokensEnc, row.id).toString('utf8'),
      ) as OidcTokens;
      return { row, tokens };
    } catch {
      await this.delete(id); // key rotated or tampered: treat as logged out
      return null;
    }
  }

  async updateTokens(id: string, tokens: OidcTokens): Promise<void> {
    await this.db
      .update(authSessions)
      .set({ tokensEnc: this.sealer.seal(JSON.stringify(tokens), id), lastUsedAt: new Date() })
      .where(eq(authSessions.id, id));
  }

  /** Sliding idle timeout. Written at most once a minute per session. */
  async touch(row: SessionRow): Promise<void> {
    if (Date.now() - row.lastUsedAt.getTime() < 60_000) return;
    await this.db
      .update(authSessions)
      .set({ lastUsedAt: new Date() })
      .where(eq(authSessions.id, row.id));
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(authSessions).where(eq(authSessions.id, id));
  }

  /** Back-channel logout / deprovisioning: drop every session of a user or Keycloak session. */
  async deleteBy(match: { sub?: string; kcSid?: string }): Promise<number> {
    const conds = [
      ...(match.sub ? [eq(authSessions.sub, match.sub)] : []),
      ...(match.kcSid ? [eq(authSessions.kcSid, match.kcSid)] : []),
    ];
    if (conds.length === 0) return 0;
    const rows = await this.db
      .delete(authSessions)
      .where(or(...conds))
      .returning({ id: authSessions.id });
    return rows.length;
  }

  /** Retention: expired sessions are removed a day after they end (doc/08 §5). */
  async purgeExpired(): Promise<number> {
    const cutoff = new Date(Date.now() - 24 * 3600_000);
    const rows = await this.db
      .delete(authSessions)
      .where(
        or(
          lt(authSessions.expiresAt, cutoff),
          lt(authSessions.lastUsedAt, new Date(cutoff.getTime() - this.idleMs)),
        ),
      )
      .returning({ id: authSessions.id });
    return rows.length;
  }
}
