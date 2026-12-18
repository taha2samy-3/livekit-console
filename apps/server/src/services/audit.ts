import type { Logger } from 'pino';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import type { Actor } from '../auth/actor.js';
import { sql } from 'drizzle-orm';

export type AuditEntry = {
  actor: Actor;
  projectId: string | null;
  action: string; // 'participant.remove', 'room.create' …
  targetType?: string;
  targetId?: string;
  result: 'success' | 'denied' | 'error';
  details?: Record<string, unknown>;
};

/** Keys that must never reach the audit log (R5, S13). */
const SECRET_KEY = /secret|password|token|authorization|cookie|key$/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1),
      ]),
    );
  }
  return value;
}

/**
 * R4 / P7: every mutation writes an audit row (success, denied or error). Writes go through the
 * system pool so a rolled-back business transaction still leaves its audit trace.
 */
export class AuditWriter {
  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  async write(e: AuditEntry): Promise<void> {
    try {
      await this.db.insert(auditLog).values({
        id: sql`console_uuidv7()` as unknown as string,
        at: new Date(),
        projectId: e.projectId,
        actorSub: e.actor.sub,
        actorName: e.actor.name,
        via: e.actor.via,
        clientId: e.actor.clientId,
        ip: e.actor.ip ?? null,
        requestId: e.actor.requestId ?? null,
        action: e.action,
        targetType: e.targetType ?? null,
        targetId: e.targetId ?? null,
        result: e.result,
        details: e.details ? (redact(e.details) as Record<string, unknown>) : null,
      });
    } catch (err) {
      // Never swallow silently: the audit is a compliance record.
      this.log.error({ err, action: e.action, result: e.result }, 'audit write failed');
      throw err;
    }
  }
}
