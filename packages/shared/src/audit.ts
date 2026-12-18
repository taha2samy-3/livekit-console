import { z } from 'zod';

export const auditQuerySchema = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  actor: z.string().max(200).optional(),
  action: z.string().max(100).optional(),
  result: z.enum(['success', 'denied', 'error']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export type AuditEntryDto = {
  id: string;
  at: string;
  actorSub: string;
  actorName: string | null;
  via: 'web' | 'mcp' | 'service' | 'system';
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: 'success' | 'denied' | 'error';
  ip: string | null;
  details: unknown;
};
