import { z } from 'zod';
import { identitySchema, roomNameSchema } from './schemas.js';
import type { ParticipantKind } from './rooms.js';

/** Query for the sessions list (doc/09 §2). `from`/`to` are ISO instants; `has` filters flags. */
export const sessionsQuerySchema = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  room: roomNameSchema.optional(),
  identity: identitySchema.optional(),
  has: z.enum(['recording', 'sip', 'agent']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});
export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;

export const exportFormatSchema = z.enum(['csv', 'json']);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

export type SessionDto = {
  id: string;
  room: string;
  startedAt: string;
  endedAt: string | null;
  endedReason: string | null;
  durationSeconds: number | null;
  peakParticipants: number;
  hasRecording: boolean;
  hasSip: boolean;
  hasAgent: boolean;
  aborted: number;
};

export type SessionParticipantDto = {
  id: string;
  identity: string;
  name: string | null;
  kind: ParticipantKind;
  joinedAt: string;
  leftAt: string | null;
  leftReason: string | null;
};

export type TimelineEventType =
  | 'room.started'
  | 'room.finished'
  | 'participant.joined'
  | 'participant.left'
  | 'participant.aborted'
  | 'track.published'
  | 'track.unpublished';

export type TimelineEventDto = {
  at: string;
  type: TimelineEventType;
  identity?: string;
  name?: string | null;
  kind?: ParticipantKind;
  trackSource?: string | null;
  detail?: string | null;
};

export type SessionDetailDto = SessionDto & {
  participants: SessionParticipantDto[];
  timeline: TimelineEventDto[];
};

export const whereIsQuerySchema = z.object({ q: z.string().trim().min(2).max(100) });

export type WhereIsLive = {
  room: string;
  identity: string;
  name: string;
  kind: ParticipantKind;
  joinedAt: string | null;
  micMuted: boolean | null;
  cameraOn: boolean;
};

export type WhereIsToday = {
  sessionId: string;
  room: string;
  identity: string;
  name: string | null;
  joinedAt: string;
  leftAt: string | null;
};

export type WhereIsResult = { live: WhereIsLive[]; today: WhereIsToday[]; truncated: boolean };
