import type { Permission } from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import type { AuditWriter } from './audit.js';
import { denied } from './errors.js';

/**
 * R3: the first thing every service method does. A denial is audited, then thrown as 403.
 * (Project membership was already checked when the project was resolved: non-members get 404.)
 */
export async function assertPermission(
  audit: AuditWriter,
  actor: Actor,
  projectId: string | null,
  perm: Permission,
  action: string,
  target?: { type: string; id: string },
): Promise<void> {
  if (actor.permissions.has(perm)) return;
  await audit.write({
    actor,
    projectId,
    action,
    result: 'denied',
    ...(target ? { targetType: target.type, targetId: target.id } : {}),
    details: { requiredPermission: perm },
  });
  throw denied(perm);
}

/** Runs a mutation and audits success or error (R4). */
export async function audited<T>(
  audit: AuditWriter,
  entry: {
    actor: Actor;
    projectId: string | null;
    action: string;
    target?: { type: string; id: string };
    details?: Record<string, unknown>;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const base = {
    actor: entry.actor,
    projectId: entry.projectId,
    action: entry.action,
    ...(entry.target ? { targetType: entry.target.type, targetId: entry.target.id } : {}),
  };
  try {
    const out = await fn();
    await audit.write({
      ...base,
      result: 'success',
      ...(entry.details ? { details: entry.details } : {}),
    });
    return out;
  } catch (err) {
    await audit.write({
      ...base,
      result: 'error',
      details: { ...entry.details, error: (err as Error).message },
    });
    throw err;
  }
}
