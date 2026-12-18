import { asc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { connections, projects } from '../db/schema.js';
import type { Actor } from '../auth/actor.js';
import { notFound } from './errors.js';

export type ConnectionRecord = typeof connections.$inferSelect;
export type ProjectRecord = typeof projects.$inferSelect;
/** A project resolved for a request, with its LiveKit connection. */
export type ProjectContext = ProjectRecord & { connection: ConnectionRecord };

/**
 * Reads projects and connections (small, platform-level tables) with a short cache.
 * Membership comes from Keycloak groups only (P4): the Console stores no role assignments.
 */
export class ProjectRegistry {
  private cache: { at: number; projects: ProjectContext[] } | null = null;

  constructor(
    private readonly db: Db,
    private readonly ttlMs = 10_000,
  ) {}

  invalidate() {
    this.cache = null;
  }

  async all(): Promise<ProjectContext[]> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return this.cache.projects;
    const rows = await this.db
      .select({ p: projects, c: connections })
      .from(projects)
      .innerJoin(connections, eq(projects.connectionId, connections.id))
      .where(isNull(projects.archivedAt))
      .orderBy(asc(projects.slug));
    const list = rows.map((r) => ({ ...r.p, connection: r.c }));
    this.cache = { at: Date.now(), projects: list };
    return list;
  }

  async listForActor(actor: Actor): Promise<ProjectContext[]> {
    const all = await this.all();
    return actor.isPlatformAdmin ? all : all.filter((p) => actor.projects.includes(p.slug));
  }

  /** doc/02 §7: not a member → 404 (never reveal that the project exists). */
  async resolveForActor(actor: Actor, slug: string): Promise<ProjectContext> {
    const p = (await this.all()).find((x) => x.slug === slug);
    if (!p || !(actor.isPlatformAdmin || actor.projects.includes(slug))) throw notFound('Project');
    return p;
  }

  async onConnection(connectionId: string): Promise<ProjectContext[]> {
    return (await this.all()).filter((p) => p.connectionId === connectionId);
  }

  async connection(id: string): Promise<ConnectionRecord | undefined> {
    const [c] = await this.db.select().from(connections).where(eq(connections.id, id));
    return c;
  }
}
