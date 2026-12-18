import {
  ParticipantInfo_Kind,
  ParticipantInfo_State,
  TrackSource,
  TrackType,
} from '@livekit/protocol';
import type { ParticipantInfo, Room, TrackInfo } from 'livekit-server-sdk';
import type { ParticipantDto, ParticipantKind, RoomDto, TrackDto } from '@lkc/shared';

const lower = (v: string | undefined, fallback = 'unknown') => (v ? v.toLowerCase() : fallback);

function epochToIso(seconds: bigint | number | undefined, ms?: bigint | number): string | null {
  const m = ms !== undefined && Number(ms) > 0 ? Number(ms) : Number(seconds ?? 0) * 1000;
  return m > 0 ? new Date(m).toISOString() : null;
}

/** `shortName` must come from roomScope.fromLiveKitRoom (R6). */
export function roomDto(room: Room, shortName: string): RoomDto {
  return {
    name: shortName,
    sid: room.sid,
    numParticipants: room.numParticipants,
    numPublishers: room.numPublishers,
    maxParticipants: room.maxParticipants,
    emptyTimeout: room.emptyTimeout,
    departureTimeout: room.departureTimeout,
    metadata: room.metadata,
    createdAt: epochToIso(room.creationTime, room.creationTimeMs),
    activeRecording: room.activeRecording,
  };
}

export function participantKind(kind: ParticipantInfo_Kind): ParticipantKind {
  const k = lower(ParticipantInfo_Kind[kind]);
  return (
    (['standard', 'ingress', 'egress', 'sip', 'agent', 'connector', 'bridge'] as const).find(
      (x) => x === k,
    ) ?? 'unknown'
  );
}

export function trackDto(t: TrackInfo): TrackDto {
  const type = lower(TrackType[t.type]);
  return {
    sid: t.sid,
    type: type === 'audio' || type === 'video' || type === 'data' ? type : 'unknown',
    source: lower(TrackSource[t.source]),
    name: t.name,
    muted: t.muted,
    mimeType: t.mimeType,
    simulcast: t.simulcast,
    width: t.width,
    height: t.height,
  };
}

export function participantDto(p: ParticipantInfo): ParticipantDto {
  const perm = p.permission;
  return {
    identity: p.identity,
    sid: p.sid,
    name: p.name,
    kind: participantKind(p.kind),
    state: lower(ParticipantInfo_State[p.state]),
    joinedAt: epochToIso(p.joinedAt, p.joinedAtMs),
    metadata: p.metadata,
    attributes: { ...p.attributes },
    permission: perm
      ? {
          canSubscribe: perm.canSubscribe,
          canPublish: perm.canPublish,
          canPublishData: perm.canPublishData,
          canUpdateMetadata: perm.canUpdateMetadata,
          hidden: perm.hidden,
          canPublishSources: perm.canPublishSources
            .map((s) => lower(TrackSource[s]))
            .filter((s): s is 'camera' | 'microphone' | 'screen_share' | 'screen_share_audio' =>
              ['camera', 'microphone', 'screen_share', 'screen_share_audio'].includes(s),
            ),
        }
      : null,
    isPublisher: p.isPublisher,
    region: p.region,
    tracks: p.tracks.map(trackDto),
  };
}
