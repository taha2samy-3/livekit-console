import { z } from 'zod';
import { roomNameSchema } from './schemas.js';

/** Metadata is a string in LiveKit; the UI edits it as JSON, but any string ≤ 64 KiB is accepted. */
const metadata = z.string().max(64 * 1024);

export const createRoomSchema = z.object({
  name: roomNameSchema,
  maxParticipants: z.number().int().min(0).max(10_000).optional(),
  emptyTimeout: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 3600)
    .optional(),
  departureTimeout: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600)
    .optional(),
  metadata: metadata.optional(),
});
export type CreateRoomInput = z.infer<typeof createRoomSchema>;

export const updateRoomMetadataSchema = z.object({ metadata });

export const participantPermissionSchema = z
  .object({
    canSubscribe: z.boolean(),
    canPublish: z.boolean(),
    canPublishData: z.boolean(),
    canUpdateMetadata: z.boolean(),
    hidden: z.boolean(),
    canPublishSources: z.array(
      z.enum(['camera', 'microphone', 'screen_share', 'screen_share_audio']),
    ),
  })
  .partial();

export const updateParticipantSchema = z
  .object({
    name: z.string().max(256).optional(),
    metadata: metadata.optional(),
    attributes: z.record(z.string().max(256), z.string().max(16 * 1024)).optional(),
    permission: participantPermissionSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'nothing to update');
export type UpdateParticipantInput = z.infer<typeof updateParticipantSchema>;

export const muteTrackSchema = z.object({ muted: z.boolean() });

export type ParticipantKind =
  'standard' | 'ingress' | 'egress' | 'sip' | 'agent' | 'connector' | 'bridge' | 'unknown';

export type TrackDto = {
  sid: string;
  type: 'audio' | 'video' | 'data' | 'unknown';
  source: string;
  name: string;
  muted: boolean;
  mimeType: string;
  simulcast: boolean;
  width: number;
  height: number;
};

export type ParticipantDto = {
  identity: string;
  sid: string;
  name: string;
  kind: ParticipantKind;
  state: string;
  joinedAt: string | null;
  metadata: string;
  attributes: Record<string, string>;
  permission: z.infer<typeof participantPermissionSchema> | null;
  isPublisher: boolean;
  region: string;
  tracks: TrackDto[];
};

export type RoomDto = {
  /** Without the project prefix (R6). */
  name: string;
  sid: string;
  numParticipants: number;
  numPublishers: number;
  maxParticipants: number;
  emptyTimeout: number;
  departureTimeout: number;
  metadata: string;
  createdAt: string | null;
  activeRecording: boolean;
};
