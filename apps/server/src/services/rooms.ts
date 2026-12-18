import type { CreateRoomInput, ParticipantDto, RoomDto, UpdateParticipantInput } from '@lkc/shared';
import { TrackSource } from '@livekit/protocol';
import type { Actor } from '../auth/actor.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import { participantDto, roomDto } from '../livekit/dto.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

export type RoomServiceDeps = { livekit: LiveKitAdapter; audit: AuditWriter };

/**
 * Rooms and participants (P1-11, P1-12). Business logic lives here only (R2); REST and MCP call
 * the same methods. Every method takes the actor and project and checks permission first (R3).
 * Rooms outside the project's prefix are reported as 404, never 403 (doc/03 §3.2).
 */
export class RoomService {
  constructor(private readonly d: RoomServiceDeps) {}

  private client(p: ProjectContext) {
    return this.d.livekit.rooms(p.connection);
  }

  private target(room: string) {
    return { type: 'room', id: room };
  }

  /** The LiveKit room for a short name, or 404 when it does not exist in this project. */
  private async requireRoom(p: ProjectContext, room: string) {
    const full = toLiveKitRoom(p, room);
    const [found] = await this.d.livekit.call(() => this.client(p).listRooms([full]));
    if (!found || fromLiveKitRoom(p, found.name) === null) throw notFound('Room');
    return found;
  }

  async list(actor: Actor, p: ProjectContext): Promise<RoomDto[]> {
    await assertPermission(this.d.audit, actor, p.id, 'rooms:read', 'room.list');
    const rooms = await this.d.livekit.call(() => this.client(p).listRooms());
    const out: RoomDto[] = [];
    for (const r of rooms) {
      const short = fromLiveKitRoom(p, r.name);
      if (short !== null) out.push(roomDto(r, short));
    }
    return out.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }

  async get(actor: Actor, p: ProjectContext, room: string): Promise<RoomDto> {
    await assertPermission(this.d.audit, actor, p.id, 'rooms:read', 'room.get', this.target(room));
    return roomDto(await this.requireRoom(p, room), room);
  }

  async create(actor: Actor, p: ProjectContext, input: CreateRoomInput): Promise<RoomDto> {
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'rooms:write',
      'room.create',
      this.target(input.name),
    );
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'room.create',
        target: this.target(input.name),
        details: { ...input },
      },
      async () => {
        const full = toLiveKitRoom(p, input.name);
        // CreateRoom is idempotent in LiveKit; the API promises 409 for an existing room.
        const [existing] = await this.d.livekit.call(() => this.client(p).listRooms([full]));
        if (existing) throw new ServiceError('conflict', 'Conflict', 'Room already exists');
        const created = await this.d.livekit.call(() =>
          this.client(p).createRoom({
            name: full,
            ...(input.maxParticipants !== undefined
              ? { maxParticipants: input.maxParticipants }
              : {}),
            ...(input.emptyTimeout !== undefined ? { emptyTimeout: input.emptyTimeout } : {}),
            ...(input.departureTimeout !== undefined
              ? { departureTimeout: input.departureTimeout }
              : {}),
            ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
          }),
        );
        return roomDto(created, input.name);
      },
    );
  }

  async end(actor: Actor, p: ProjectContext, room: string): Promise<void> {
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'rooms:write',
      'room.delete',
      this.target(room),
    );
    const existing = await this.requireRoom(p, room);
    await audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'room.delete',
        target: this.target(room),
        details: { participants: existing.numParticipants, recording: existing.activeRecording },
      },
      () => this.d.livekit.call(() => this.client(p).deleteRoom(existing.name)),
    );
  }

  async updateMetadata(
    actor: Actor,
    p: ProjectContext,
    room: string,
    metadata: string,
  ): Promise<RoomDto> {
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'rooms:write',
      'room.metadata.update',
      this.target(room),
    );
    const existing = await this.requireRoom(p, room);
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'room.metadata.update',
        target: this.target(room),
        details: { before: existing.metadata, after: metadata },
      },
      async () =>
        roomDto(
          await this.d.livekit.call(() =>
            this.client(p).updateRoomMetadata(existing.name, metadata),
          ),
          room,
        ),
    );
  }

  // ───────────── Participants ─────────────

  private ptarget(room: string, identity: string) {
    return { type: 'participant', id: `${room}/${identity}` };
  }

  async listParticipants(actor: Actor, p: ProjectContext, room: string): Promise<ParticipantDto[]> {
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'rooms:read',
      'participant.list',
      this.target(room),
    );
    const r = await this.requireRoom(p, room);
    const list = await this.d.livekit.call(() => this.client(p).listParticipants(r.name));
    return list.map(participantDto);
  }

  async getParticipant(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
  ): Promise<ParticipantDto> {
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'rooms:read',
      'participant.get',
      this.ptarget(room, identity),
    );
    const r = await this.requireRoom(p, room);
    return participantDto(
      await this.d.livekit.call(() => this.client(p).getParticipant(r.name, identity)),
    );
  }

  async removeParticipant(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
  ): Promise<void> {
    const target = this.ptarget(room, identity);
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'participants:write',
      'participant.remove',
      target,
    );
    const r = await this.requireRoom(p, room);
    await audited(
      this.d.audit,
      { actor, projectId: p.id, action: 'participant.remove', target },
      () => this.d.livekit.call(() => this.client(p).removeParticipant(r.name, identity)),
    );
  }

  async muteTrack(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
    trackSid: string,
    muted: boolean,
  ) {
    const target = this.ptarget(room, identity);
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'participants:write',
      'participant.track.mute',
      target,
    );
    const r = await this.requireRoom(p, room);
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'participant.track.mute',
        target,
        details: { trackSid, muted },
      },
      async () => {
        const t = await this.d.livekit.call(() =>
          this.client(p).mutePublishedTrack(r.name, identity, trackSid, muted),
        );
        return { sid: t.sid, muted: t.muted };
      },
    );
  }

  async updateParticipant(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
    input: UpdateParticipantInput,
  ): Promise<ParticipantDto> {
    const target = this.ptarget(room, identity);
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'participants:write',
      'participant.update',
      target,
    );
    const r = await this.requireRoom(p, room);
    return audited(
      this.d.audit,
      { actor, projectId: p.id, action: 'participant.update', target, details: { ...input } },
      async () => {
        const { canPublishSources, ...perm } = input.permission ?? {};
        const updated = await this.d.livekit.call(() =>
          this.client(p).updateParticipant(r.name, identity, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
            ...(input.attributes ? { attributes: input.attributes } : {}),
            ...(input.permission
              ? {
                  permission: {
                    ...perm,
                    ...(canPublishSources
                      ? {
                          canPublishSources: canPublishSources.map(
                            (s) => TrackSource[s.toUpperCase() as keyof typeof TrackSource],
                          ),
                        }
                      : {}),
                  },
                }
              : {}),
          }),
        );
        return participantDto(updated);
      },
    );
  }
}
