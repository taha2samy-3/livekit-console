import { z } from 'zod';
import type { Permission } from './permissions.js';
import { identitySchema, roomNameSchema } from './schemas.js';

// ───────────── MCP kill switches (doc/10 §5) ─────────────

/** Platform level. The effective value is this AND the MCP_ENABLED / MCP_WRITE_ENABLED env vars. */
export const mcpPlatformSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  writeEnabled: z.boolean().default(true),
});
export type McpPlatformSettings = z.infer<typeof mcpPlatformSettingsSchema>;

export type McpStatusDto = {
  /** From the deployment (env). The platform switch cannot turn on what the env turned off. */
  env: { enabled: boolean; writeEnabled: boolean };
  settings: McpPlatformSettings;
  endpoint: string;
  resourceMetadata: string;
};

export type McpToolInfoDto = {
  name: string;
  title: string;
  description: string;
  permission: Permission | null;
  kind: 'read' | 'write' | 'destructive';
  scoped: boolean;
  /** Whether the current actor can call this tool under their role and current MCP switches. */
  allowed: boolean;
  /** Whether the underlying server feature flag is currently off (e.g., move/RPC). */
  featureDisabled?: boolean;
};

export type ProjectMcpDto = {
  endpoint: string;
  resourceMetadata: string;
  issuer: string;
  platformEnabled: boolean;
  platformWriteEnabled: boolean;
  projectAllowed: boolean;
  projectWriteAllowed: boolean;
  effectiveEnabled: boolean;
  effectiveWriteEnabled: boolean;
  tools: McpToolInfoDto[];
};

// ───────────── Automations (doc/15 §2) ─────────────

/** Webhook events an automation can react to, plus a schedule. */
export const AUTOMATION_EVENTS = [
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
  'track_published',
  'egress_started',
  'egress_ended',
  'ingress_started',
  'ingress_ended',
] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];

/** Fields a condition can test. Values come from the webhook event, never from the database. */
export const AUTOMATION_FIELDS = [
  'room',
  'participant.identity',
  'participant.kind',
  'participant.name',
  'track.source',
  'egress.status',
  'egress.error',
  'ingress.status',
] as const;
export type AutomationField = (typeof AUTOMATION_FIELDS)[number];

export const AUTOMATION_OPS = ['eq', 'neq', 'glob', 'contains', 'exists'] as const;

export const automationConditionSchema = z.object({
  field: z.enum(AUTOMATION_FIELDS),
  op: z.enum(AUTOMATION_OPS),
  value: z.string().max(256).default(''),
});
export type AutomationCondition = z.infer<typeof automationConditionSchema>;

/** Five-field cron; pg-boss runs the schedule check every minute (IMP-066). */
const cronSchema = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, 'Five cron fields: minute hour day month weekday');

export const automationTriggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('event'), event: z.enum(AUTOMATION_EVENTS) }),
  z.object({ type: z.literal('schedule'), cron: cronSchema }),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

/**
 * Actions call the Service Layer as the automation's system actor. `room` is optional for event
 * triggers (the event's room is used) and required for schedules.
 */
export const automationActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start_egress'),
    presetId: z.uuid(),
    room: roomNameSchema.optional(),
  }),
  z.object({
    type: z.literal('dispatch_agent'),
    agentName: z.string().trim().min(1).max(128),
    metadata: z
      .string()
      .max(16 * 1024)
      .optional(),
    room: roomNameSchema.optional(),
  }),
  z.object({ type: z.literal('end_room'), room: roomNameSchema.optional() }),
  z.object({
    type: z.literal('remove_participant'),
    identity: identitySchema.optional(),
    room: roomNameSchema.optional(),
  }),
  z.object({
    type: z.literal('notify'),
    channelId: z.uuid(),
    message: z.string().trim().min(1).max(1024),
  }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean().default(true),
    trigger: automationTriggerSchema,
    conditions: z.array(automationConditionSchema).max(10).default([]),
    actions: z.array(automationActionSchema).min(1).max(5),
  })
  .superRefine((v, ctx) => {
    if (v.trigger.type !== 'schedule') return;
    v.actions.forEach((a, i) => {
      if (a.type !== 'notify' && !a.room)
        ctx.addIssue({
          code: 'custom',
          path: ['actions', i, 'room'],
          message: 'A scheduled action needs a room',
        });
    });
    if (v.conditions.length)
      ctx.addIssue({
        code: 'custom',
        path: ['conditions'],
        message: 'Scheduled automations have no event to test',
      });
  });
export type AutomationInput = z.input<typeof automationInputSchema>;

export type AutomationDto = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  createdBy: string | null;
  updatedAt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
};

export type AutomationRunDto = {
  id: string;
  automationId: string;
  at: string;
  trigger: string;
  status: 'success' | 'skipped' | 'error';
  detail: Record<string, unknown>;
};

// ───────────── Notification channels (doc/12 §5) ─────────────

export const CHANNEL_TYPES = ['webhook', 'slack', 'email'] as const;

/** R5: URLs that carry a secret are stored as a reference (env var or mounted file), never the value. */
const secretRefSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'An env var / secret file name, e.g. ALERTS_SLACK_URL');

export const channelInputSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('webhook'),
    name: z.string().trim().min(1).max(100),
    urlRef: secretRefSchema,
  }),
  z.object({
    type: z.literal('slack'),
    name: z.string().trim().min(1).max(100),
    urlRef: secretRefSchema,
  }),
  z.object({
    type: z.literal('email'),
    name: z.string().trim().min(1).max(100),
    to: z.array(z.email()).min(1).max(10),
  }),
]);
export type ChannelInput = z.infer<typeof channelInputSchema>;

export type ChannelDto = {
  id: string;
  name: string;
  type: (typeof CHANNEL_TYPES)[number];
  /** The secret ref name (webhook, slack) or the recipients (email). */
  target: string;
  createdAt: string;
};

// ───────────── In-console alerts (doc/12 §5) ─────────────

/** Conditions the Console can evaluate from its own tables (no metrics backend needed). */
export const ALERT_KINDS = [
  'webhooks_stalled',
  'egress_failures',
  'sip_failure_rate',
  'participant_aborts',
  'deprovision_lag',
  'otel_export_lag',
  'agent_unhealthy',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** Default threshold and window per kind, and what the threshold means. */
export const ALERT_DEFAULTS: Record<
  AlertKind,
  { threshold: number; windowMinutes: number; unit: 'count' | 'percent' | 'minutes' }
> = {
  webhooks_stalled: { threshold: 10, windowMinutes: 10, unit: 'minutes' },
  egress_failures: { threshold: 3, windowMinutes: 10, unit: 'count' },
  sip_failure_rate: { threshold: 10, windowMinutes: 15, unit: 'percent' },
  participant_aborts: { threshold: 10, windowMinutes: 15, unit: 'count' },
  deprovision_lag: { threshold: 5, windowMinutes: 5, unit: 'minutes' },
  otel_export_lag: { threshold: 5, windowMinutes: 5, unit: 'minutes' },
  agent_unhealthy: { threshold: 1, windowMinutes: 5, unit: 'count' },
};

export const alertRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(ALERT_KINDS),
  enabled: z.boolean().default(true),
  threshold: z.number().min(0).max(1_000_000),
  windowMinutes: z.number().int().min(1).max(1440),
  channelIds: z.array(z.uuid()).max(5).default([]),
});
export type AlertRuleInput = z.input<typeof alertRuleInputSchema>;

export type AlertRuleDto = {
  id: string;
  name: string;
  kind: AlertKind;
  enabled: boolean;
  threshold: number;
  windowMinutes: number;
  channelIds: string[];
  state: 'ok' | 'firing';
  lastValue: number | null;
  lastEvalAt: string | null;
  lastChangeAt: string | null;
};

export type AlertEventDto = {
  id: string;
  ruleId: string;
  ruleName: string;
  at: string;
  state: 'ok' | 'firing';
  value: number;
  message: string;
};

// ───────────── Participant move / forward / RPC (P3-08) ─────────────

export const moveParticipantSchema = z.object({
  destinationRoom: roomNameSchema,
  mode: z.enum(['move', 'forward']).default('move'),
});

export const performRpcSchema = z.object({
  method: z.string().trim().min(1).max(128),
  payload: z
    .string()
    .max(15 * 1024)
    .default(''),
  responseTimeoutMs: z.number().int().min(1000).max(15_000).default(10_000),
});

/** What the server has turned on (P3-08 feature flags), for the UI. */
export type FeaturesDto = { participantMove: boolean; participantRpc: boolean };

// ───────────── Saved views for list pages (P3-09) ─────────────

export const SAVED_VIEW_SCOPES = [
  'events',
  'sessions',
  'audit',
  'egress',
  'recordings',
  'sip-calls',
] as const;
export type SavedViewScope = (typeof SAVED_VIEW_SCOPES)[number];

/** A list page's filters as URL search params (string values only). */
export const listViewInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  params: z
    .record(z.string().max(64), z.string().max(512))
    .refine((r) => Object.keys(r).length <= 20),
});
export type ListViewInput = z.infer<typeof listViewInputSchema>;
export type ListViewDto = {
  id: string;
  name: string;
  params: Record<string, string>;
  createdAt: string;
};
