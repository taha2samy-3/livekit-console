import { z } from 'zod';
import { identitySchema, roomNameSchema } from './schemas.js';

// ───────────── Storage targets (P2-01) ─────────────

/** Names a Secret / env prefix: `<REF>_ACCESS_KEY_ID` and `<REF>_SECRET_ACCESS_KEY` (R5). */
const secretRef = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,62}$/, 'Use upper-case letters, digits and _ (a Secret name)');

export const storageTargetInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  bucket: z.string().trim().min(3).max(63),
  region: z.string().trim().max(64).default(''),
  endpoint: z.url().max(512).optional(),
  forcePathStyle: z.boolean().default(false),
  pathPrefix: z
    .string()
    .trim()
    .max(256)
    .regex(/^[A-Za-z0-9!_.*'()/-]*$/, 'Letters, digits and / - _ . only')
    .default(''),
  credentialsRef: secretRef,
});
export type StorageTargetInput = z.input<typeof storageTargetInputSchema>;

export type StorageTargetDto = {
  id: string;
  name: string;
  bucket: string;
  region: string;
  endpoint: string | null;
  forcePathStyle: boolean;
  pathPrefix: string;
  credentialsRef: string;
  createdAt: string;
};

export type StorageTestResult = { ok: boolean; error?: string };

// ───────────── Egress (P2-02) ─────────────

export const EGRESS_TYPES = [
  'room_composite',
  'web',
  'participant',
  'track_composite',
  'track',
] as const;
export type EgressType = (typeof EGRESS_TYPES)[number];

export const ENCODING_PRESETS = [
  'H264_720P_30',
  'H264_720P_60',
  'H264_1080P_30',
  'H264_1080P_60',
] as const;

const rtmpUrl = z
  .string()
  .max(1024)
  .regex(/^rtmps?:\/\/\S+$/, 'An rtmp:// or rtmps:// URL');

/** Where the output goes: a recording on a storage target, live streams, or both. */
export const egressOutputSchema = z
  .object({
    storageTargetId: z.uuid().optional(),
    streamUrls: z.array(rtmpUrl).max(5).default([]),
  })
  .refine(
    (o) => o.storageTargetId || o.streamUrls.length > 0,
    'Pick a recording target or a stream URL',
  );

export const egressOptionsSchema = z.object({
  layout: z.string().max(64).optional(),
  audioOnly: z.boolean().optional(),
  videoOnly: z.boolean().optional(),
  encoding: z.enum(ENCODING_PRESETS).optional(),
});
export type EgressOptions = z.infer<typeof egressOptionsSchema>;

export const startEgressSchema = z
  .object({
    type: z.enum(EGRESS_TYPES),
    room: roomNameSchema.optional(),
    /** `web` only: the page to record. */
    url: z.url().max(2048).optional(),
    identity: identitySchema.optional(),
    audioTrackId: z.string().max(64).optional(),
    videoTrackId: z.string().max(64).optional(),
    trackId: z.string().max(64).optional(),
    options: egressOptionsSchema.default({}),
    output: egressOutputSchema,
    presetId: z.uuid().optional(),
  })
  .superRefine((v, ctx) => {
    const need = (field: keyof typeof v, ok: boolean) =>
      ok || ctx.addIssue({ code: 'custom', path: [field], message: `Required for ${v.type}` });
    if (v.type === 'web') need('url', !!v.url);
    else need('room', !!v.room);
    if (v.type === 'participant') need('identity', !!v.identity);
    if (v.type === 'track_composite') need('audioTrackId', !!(v.audioTrackId || v.videoTrackId));
    if (v.type === 'track') {
      need('trackId', !!v.trackId);
      // A track egress writes one file and cannot stream (LiveKit TrackEgress).
      need('output', !!v.output.storageTargetId && v.output.streamUrls.length === 0);
    }
  });
export type StartEgressInput = z.input<typeof startEgressSchema>;

export const updateLayoutSchema = z.object({ layout: z.string().min(1).max(64) });
export const updateStreamSchema = z.object({
  add: z.array(rtmpUrl).max(5).default([]),
  remove: z.array(rtmpUrl).max(5).default([]),
});

export const egressPresetInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  type: z.enum(EGRESS_TYPES),
  options: egressOptionsSchema.default({}),
  /** Stream URLs hold stream keys (secrets), so a preset keeps only the recording target. */
  output: z.object({ storageTargetId: z.uuid().optional() }).default({}),
});
export type EgressPresetInput = z.input<typeof egressPresetInputSchema>;

export type EgressPresetDto = {
  id: string;
  name: string;
  type: EgressType;
  options: EgressOptions;
  output: { storageTargetId?: string };
  createdAt: string;
};

export type EgressDto = {
  egressId: string;
  room: string | null;
  type: string;
  status: string;
  startedBy: string | null;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  /** Stream URLs with any key part masked (doc/13). */
  streams: string[];
  storageTargetId: string | null;
};

export const egressListQuerySchema = z.object({
  status: z.enum(['active', 'ended', 'all']).default('all'),
  room: roomNameSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ───────────── Recordings (P2-03) ─────────────

export type RecordingDto = {
  id: string;
  egressId: string | null;
  room: string | null;
  storageTargetId: string;
  objectKey: string;
  contentType: string | null;
  durationMs: number | null;
  sizeBytes: number | null;
  createdAt: string;
  expiresAt: string | null;
  legalHold: boolean;
};

export const recordingsQuerySchema = z.object({
  room: roomNameSchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const legalHoldSchema = z.object({ legalHold: z.boolean() });

export type RecordingUrlDto = { url: string; expiresAt: string };

// ───────────── Ingress (P2-04) ─────────────

export const INGRESS_TYPES = ['rtmp', 'whip', 'url'] as const;
export type IngressType = (typeof INGRESS_TYPES)[number];

export const createIngressSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    type: z.enum(INGRESS_TYPES),
    room: roomNameSchema,
    participantIdentity: identitySchema,
    participantName: z.string().max(128).optional(),
    /** `url` only: the media to pull (http(s), rtmp or srt). */
    url: z
      .string()
      .max(2048)
      .regex(/^(https?|rtmps?|srt):\/\/\S+$/, 'An http(s), rtmp(s) or srt URL')
      .optional(),
    enableTranscoding: z.boolean().optional(),
  })
  .refine((v) => v.type !== 'url' || !!v.url, { path: ['url'], message: 'Required for url' });
export type CreateIngressInput = z.input<typeof createIngressSchema>;

export type IngressDto = {
  ingressId: string;
  name: string;
  type: IngressType;
  room: string;
  participantIdentity: string;
  /** The server URL to push to (RTMP / WHIP). The stream key is NOT here. */
  url: string;
  status: string;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
};

/** Returned once, right after create or rotate: the key is never stored or shown again. */
export type IngressCreatedDto = IngressDto & { streamKey: string };

// ───────────── Tokens and Playground (P2-08, P2-09) ─────────────

export const createTokenSchema = z.object({
  room: roomNameSchema,
  identity: identitySchema,
  name: z.string().max(128).optional(),
  ttlSeconds: z
    .number()
    .int()
    .min(60)
    .max(24 * 3600)
    .default(3600),
  grants: z
    .object({
      canPublish: z.boolean().default(true),
      canSubscribe: z.boolean().default(true),
      canPublishData: z.boolean().default(true),
      hidden: z.boolean().default(false),
    })
    .default({ canPublish: true, canSubscribe: true, canPublishData: true, hidden: false }),
  metadata: z
    .string()
    .max(64 * 1024)
    .optional(),
});
export type CreateTokenInput = z.input<typeof createTokenSchema>;

export type TokenDto = { token: string; url: string; expiresAt: string };

export const playgroundJoinSchema = z.object({
  room: roomNameSchema,
  mode: z.enum(['observe', 'hidden', 'publish']).default('observe'),
});

// ───────────── Webhooks viewer (P2-10) ─────────────

export const webhookEventsQuerySchema = z.object({
  event: z.string().max(64).optional(),
  room: roomNameSchema.optional(),
  errorsOnly: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type WebhookEventDto = {
  id: string;
  eventId: string;
  event: string;
  room: string | null;
  receivedAt: string;
  processedAt: string | null;
  error: string | null;
  test: boolean;
};

export type WebhookStatusDto = {
  lastReceivedAt: string | null;
  lastHourCount: number;
  lastHourErrors: number;
};
