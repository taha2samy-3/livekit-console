import { z } from 'zod';
import { PERMISSIONS, ROLES } from './permissions.js';

/** doc/03 §3.1 and doc/08 §2.1: 3–32 chars, lowercase letters, digits and '-', not at the ends. */
export const projectSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/, 'invalid project slug')
  .refine((s) => !s.includes('--'), 'project slug must not contain "--"');

/**
 * A room name as users see it (without the project prefix).
 * LiveKit itself allows any string; we keep it printable and bounded so it is safe in URLs and logs.
 */
export const roomNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:@~-]+$/, 'room name may contain letters, digits and . _ : @ ~ - only');

export const identitySchema = z.string().min(1).max(256);
export const trackSidSchema = z.string().regex(/^TR_[A-Za-z0-9]+$/);

export const roleSchema = z.enum(ROLES);
export const permissionSchema = z.enum(PERMISSIONS);

export const projectSummarySchema = z.object({
  slug: z.string(),
  name: z.string(),
  /** Shown read-only in "New room"; the server adds it (R6). */
  roomPrefix: z.string(),
  connection: z.object({
    id: z.string(),
    name: z.string(),
    /** ok | unreachable | unknown (from webhooks and reconcile-rooms) */
    status: z.string(),
    lastWebhookAt: z.string().nullable(),
  }),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

/** GET /api/v1/me */
export const meResponseSchema = z.object({
  sub: z.string(),
  name: z.string(),
  email: z.string().optional(),
  roles: z.array(roleSchema),
  permissions: z.array(permissionSchema),
  projects: z.array(projectSummarySchema),
  isPlatformAdmin: z.boolean(),
  csrfToken: z.string(),
  sessionExpiresAt: z.string(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** RFC 9457 problem+json (doc/09 §1). */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  requestId: z.string().optional(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type Problem = z.infer<typeof problemSchema>;

export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});
export type Page<T> = { items: T[]; nextCursor: string | null };
