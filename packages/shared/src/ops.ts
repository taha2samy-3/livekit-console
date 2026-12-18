import { z } from 'zod';
import { identitySchema, roomNameSchema } from './schemas.js';

// ───────────── SIP (P2-05) ─────────────

/** E.164: + and 6..15 digits (doc/06 §2.9). */
export const e164Schema = z.string().regex(/^\+[1-9]\d{5,14}$/, 'E.164, e.g. +201001234567');

const credentials = {
  /** Write-only: sent to LiveKit, never returned (doc/06 §2.9). */
  authUsername: z.string().max(128).optional(),
  authPassword: z.string().max(256).optional(),
};

export const inboundTrunkInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  numbers: z.array(e164Schema).max(50).default([]),
  allowedAddresses: z.array(z.string().max(64)).max(50).default([]),
  allowedNumbers: z.array(e164Schema).max(50).default([]),
  ...credentials,
});
export type InboundTrunkInput = z.input<typeof inboundTrunkInputSchema>;

export const outboundTrunkInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  /** SIP server host[:port] of the provider. */
  address: z
    .string()
    .trim()
    .min(3)
    .max(255)
    .regex(/^[A-Za-z0-9.-]+(:\d{1,5})?$/, 'host or host:port'),
  numbers: z.array(e164Schema).min(1).max(50),
  transport: z.enum(['auto', 'udp', 'tcp', 'tls']).default('auto'),
  ...credentials,
});
export type OutboundTrunkInput = z.input<typeof outboundTrunkInputSchema>;

export type SipTrunkDto = {
  id: string;
  direction: 'inbound' | 'outbound';
  name: string;
  numbers: string[];
  address: string | null;
  allowedAddresses: string[];
  /** Credentials exist; they are never returned. */
  hasAuth: boolean;
};

export const DISPATCH_RULE_TYPES = ['individual', 'direct', 'callee'] as const;

export const dispatchRuleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    type: z.enum(DISPATCH_RULE_TYPES),
    trunkIds: z.array(z.string().max(64)).max(20).default([]),
    /** `direct`: the room (inside the project). */
    room: roomNameSchema.optional(),
    /** `individual` / `callee`: added after the project prefix, which is forced (doc/06 §2.9). */
    roomSuffix: z
      .string()
      .max(40)
      .regex(/^[A-Za-z0-9_-]*$/)
      .default(''),
    pin: z
      .string()
      .regex(/^\d{0,12}$/)
      .optional(),
    hidePhoneNumber: z.boolean().default(false),
    agentName: z.string().max(128).optional(),
  })
  .refine((v) => v.type !== 'direct' || !!v.room, {
    path: ['room'],
    message: 'Required for direct',
  });
export type DispatchRuleInput = z.input<typeof dispatchRuleInputSchema>;

export type DispatchRuleDto = {
  id: string;
  name: string;
  type: (typeof DISPATCH_RULE_TYPES)[number] | 'unknown';
  trunkIds: string[];
  /** Room (direct) or room prefix (others), without the project prefix. */
  target: string;
  hasPin: boolean;
  hidePhoneNumber: boolean;
  agentName: string | null;
};

export const outboundCallSchema = z.object({
  trunkId: z.string().min(1).max(64),
  number: e164Schema,
  room: roomNameSchema,
  participantIdentity: identitySchema.optional(),
  agentName: z.string().max(128).optional(),
  waitUntilAnswered: z.boolean().default(false),
});
export type OutboundCallInput = z.input<typeof outboundCallSchema>;

export const transferSchema = z.object({
  room: roomNameSchema,
  identity: identitySchema,
  /** tel:+… or sip:… */
  transferTo: z
    .string()
    .max(256)
    .regex(/^(tel:\+?\d{3,15}|sip:\S+)$/),
});

export type SipCallDto = {
  id: string;
  sipCallId: string;
  direction: 'inbound' | 'outbound';
  trunkId: string | null;
  from: string | null;
  to: string | null;
  room: string | null;
  participantIdentity: string | null;
  status: string;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
};

export const sipCallsQuerySchema = z.object({
  state: z.enum(['live', 'ended', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Test call wizard (D11): steps streamed over SSE. */
export const testCallSchema = z.object({
  /** The number the caller dials (what LiveKit sees as "to"). */
  number: e164Schema,
  /** How long to wait for the call to arrive. */
  waitSeconds: z.number().int().min(5).max(120).default(60),
});
export const TEST_CALL_STEPS = ['trunk', 'rule', 'room', 'participant', 'agent', 'audio'] as const;
export type TestCallStep = {
  step: (typeof TEST_CALL_STEPS)[number];
  status: 'ok' | 'fail' | 'skip' | 'wait';
  detail: string;
};

// ───────────── Agents (P2-07) ─────────────

export const agentDefinitionInputSchema = z.object({
  agentName: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_.-]+$/),
  description: z.string().max(500).default(''),
  healthUrl: z.url().max(512).optional(),
});
export type AgentDefinitionInput = z.input<typeof agentDefinitionInputSchema>;

export type AgentDefinitionDto = {
  id: string;
  agentName: string;
  description: string;
  healthUrl: string | null;
  health: { ok: boolean | null; checkedAt: string | null; error: string | null };
};

export type ActiveAgentDto = {
  room: string;
  identity: string;
  name: string;
  agentName: string | null;
  joinedAt: string | null;
};

export const createDispatchSchema = z.object({
  room: roomNameSchema,
  agentName: z.string().trim().min(1).max(128),
  metadata: z
    .string()
    .max(64 * 1024)
    .optional(),
});
export type CreateDispatchInput = z.input<typeof createDispatchSchema>;

export type AgentDispatchDto = {
  id: string;
  room: string;
  agentName: string;
  metadata: string;
  jobs: number;
};

// ───────────── Wide events and the Explorer (P2-11, P2-12) ─────────────

export const WIDE_EVENT_TYPES = [
  'room.session',
  'participant.session',
  'agent.session',
  'egress.job',
  'ingress.session',
  'sip.call',
  'console.request',
  'console.job',
] as const;
export type WideEventType = (typeof WIDE_EVENT_TYPES)[number];

/**
 * The only fields a query may touch (R13-style whitelist): promoted columns and known attrs.
 * Anything else is rejected before SQL is built.
 */
export const EXPLORER_FIELDS = {
  room: 'column',
  identity: 'column',
  kind: 'column',
  status: 'column',
  duration_ms: 'number',
  left_reason: 'attr',
  disconnect_reason: 'attr',
  is_rejoin: 'attr',
  rejoin_index: 'attr',
  has_audio: 'attr',
  has_video: 'attr',
  agent_name: 'attr',
  egress_type: 'attr',
  sip_direction: 'attr',
  sip_trunk_id: 'attr',
  route: 'attr',
  method: 'attr',
  status_code: 'attr',
  actor_sub: 'attr',
  job: 'attr',
  ended_reason: 'attr',
} as const;
export type ExplorerField = keyof typeof EXPLORER_FIELDS;
const fieldSchema = z.enum(Object.keys(EXPLORER_FIELDS) as [ExplorerField, ...ExplorerField[]]);

export const explorerFilterSchema = z.object({
  field: fieldSchema,
  op: z.enum(['eq', 'neq', 'in', 'contains', 'gt', 'lt', 'exists']),
  value: z
    .union([z.string().max(256), z.number(), z.array(z.string().max(256)).max(50)])
    .optional(),
});
export type ExplorerFilter = z.infer<typeof explorerFilterSchema>;

export const EXPLORER_AGGS = [
  'count',
  'count_distinct',
  'avg',
  'p50',
  'p95',
  'max',
  'sum',
] as const;

export const explorerQuerySchema = z.object({
  type: z.enum(WIDE_EVENT_TYPES),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  filters: z.array(explorerFilterSchema).max(10).default([]),
  groupBy: z.array(fieldSchema).max(2).default([]),
  agg: z.enum(EXPLORER_AGGS).default('count'),
  /** Field for avg/p50/p95/max/sum (numeric) or count_distinct. */
  aggField: fieldSchema.optional(),
  limit: z.number().int().min(1).max(500).default(100),
});
export type ExplorerQuery = z.input<typeof explorerQuerySchema>;

export type WideEventDto = {
  id: string;
  type: string;
  tsStart: string;
  tsEnd: string;
  durationMs: number | null;
  room: string | null;
  identity: string | null;
  kind: string | null;
  status: string | null;
  traceId: string | null;
  attrs: Record<string, unknown>;
};

export type ExplorerResult = {
  groups: Array<{ keys: Record<string, string | null>; value: number | null; count: number }>;
  events: WideEventDto[];
  tookMs: number;
};

export const savedViewInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  query: explorerQuerySchema.omit({ from: true, to: true }).extend({
    range: z.enum(['1h', '24h', '7d', '30d']).default('24h'),
  }),
});
export type SavedViewInput = z.input<typeof savedViewInputSchema>;
export type SavedViewDto = {
  id: string;
  name: string;
  query: z.infer<typeof savedViewInputSchema>['query'];
  createdBy: string | null;
};

// ───────────── Telemetry / OTel export (P2-13) ─────────────

export const PII_MODES = ['hashed', 'full', 'none'] as const;
export type PiiMode = (typeof PII_MODES)[number];

/** Platform level (doc/12 §3.6). Headers come from a Secret, by name only (R5). */
export const platformTelemetrySchema = z.object({
  enabled: z.boolean().default(false),
  endpoint: z.url().max(512).optional(),
  headersRef: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,62}$/)
    .optional(),
  signals: z
    .object({
      traces: z.boolean().default(true),
      logs: z.boolean().default(true),
      metrics: z.boolean().default(true),
      audit: z.boolean().default(false),
    })
    .default({ traces: true, logs: true, metrics: true, audit: false }),
  traceLinkTemplate: z
    .string()
    .max(512)
    .regex(/^https?:\/\/\S*\{traceId\}\S*$/, 'An http(s) URL containing {traceId}')
    .optional(),
});
export type PlatformTelemetry = z.infer<typeof platformTelemetrySchema>;

/** Project level: opt in and choose the PII mode (default hashed, doc/12 §3.4). */
export const projectTelemetrySchema = z.object({
  enabled: z.boolean().default(false),
  pii: z.enum(PII_MODES).default('hashed'),
});
export type ProjectTelemetry = z.infer<typeof projectTelemetrySchema>;

export type ExportStatusDto = {
  stream: string;
  projectId: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  failures: number;
  lagSeconds: number | null;
};

export const reexportSchema = z.object({ from: z.iso.datetime() });

// ───────────── Project settings (P2-16) ─────────────

export const projectSettingsSchema = z.object({
  retention: z
    .object({
      recordingsDays: z.number().int().min(1).max(3650).default(90),
      wideEventsDays: z.number().int().min(1).max(400).default(395),
    })
    .default({ recordingsDays: 90, wideEventsDays: 395 }),
  tokens: z
    .object({ maxTtlSeconds: z.number().int().min(60).max(86_400).default(14_400) })
    .default({ maxTtlSeconds: 14_400 }),
  recording: z
    .object({
      /** IMP-029: off unless an admin turns it on and picks a target. */
      autoRecord: z.boolean().default(false),
      storageTargetId: z.uuid().optional(),
      presetId: z.uuid().optional(),
    })
    .refine((r) => !r.autoRecord || !!r.storageTargetId, {
      path: ['storageTargetId'],
      message: 'Auto-recording needs a storage target',
    })
    .default({ autoRecord: false }),
  defaults: z
    .object({
      language: z.enum(['', 'ar', 'en']).default(''),
      theme: z.enum(['', 'light', 'dark', 'contrast']).default(''),
    })
    .default({ language: '', theme: '' }),
  telemetry: projectTelemetrySchema.default({ enabled: false, pii: 'hashed' }),
  /** doc/10 §5: per-project MCP switch, under the platform switch. */
  mcp: z
    .object({ allowed: z.boolean().default(true), writeAllowed: z.boolean().default(true) })
    .default({ allowed: true, writeAllowed: true }),
});
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;
export type ProjectSettingsInput = z.input<typeof projectSettingsSchema>;
