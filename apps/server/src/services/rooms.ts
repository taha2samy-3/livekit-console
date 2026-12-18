import {
  moveParticipantSchema,
  performRpcSchema,
  type CreateRoomInput,
  type FeaturesDto,
  type ParticipantDto,
  type RoomDto,
  type UpdateParticipantInput,
} from '@lkc/shared';
import { PerformRpcRequest, PerformRpcResponse, TrackSource } from '@livekit/protocol';
import type { Actor } from '../auth/actor.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import { participantDto, roomDto } from '../livekit/dto.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

export type RoomServiceDeps = {
  livekit: LiveKitAdapter;
  audit: AuditWriter;
  /** P3-08 feature flags (off unless tested on your LiveKit version). */
  features?: FeaturesDto;
};

/** The SDK's Twirp client; PerformRpc has no SDK method yet (P3-08). */
type TwirpClient = {
  rpc: { request(svc: string, method: string, data: unknown, headers: unknown): Promise<unknown> };
  authHeader(grant: Record<string, unknown>): Promise<Record<string, string>>;
};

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

  features(): FeaturesDto {
    return this.d.features ?? { participantMove: false, participantRpc: false };
  }

  /** P3-08: move (leave + join) or forward (stay + also join) to another room in the same project. */
  async moveParticipant(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
    raw: unknown,
  ): Promise<void> {
    const target = this.ptarget(room, identity);
    const i = moveParticipantSchema.parse(raw);
    const action = i.mode === 'move' ? 'participant.move' : 'participant.forward';
    await assertPermission(this.d.audit, actor, p.id, 'participants:write', action, target);
    if (!this.features().participantMove)
      throw new ServiceError(
        'conflict',
        'Not available',
        'Participant move is turned off on this server',
      );
    if (i.destinationRoom === room)
      throw new ServiceError('validation', 'Invalid request', 'Pick another room');
    const r = await this.requireRoom(p, room);
    const dest = toLiveKitRoom(p, i.destinationRoom);
    await audited(
      this.d.audit,
      { actor, projectId: p.id, action, target, details: { destinationRoom: i.destinationRoom } },
      () =>
        this.d.livekit.call(() =>
          i.mode === 'move'
            ? this.client(p).moveParticipant(r.name, identity, dest)
            : this.client(p).forwardParticipant(r.name, identity, dest),
        ),
    );
  }

  /** P3-08: call an RPC method on a participant (usually an agent) and return its answer. */
  async performRpc(
    actor: Actor,
    p: ProjectContext,
    room: string,
    identity: string,
    raw: unknown,
  ): Promise<{ payload: string }> {
    const target = this.ptarget(room, identity);
    const i = performRpcSchema.parse(raw);
    await assertPermission(
      this.d.audit,
      actor,
      p.id,
      'participants:write',
      'participant.rpc',
      target,
    );
    if (!this.features().participantRpc)
      throw new ServiceError('conflict', 'Not available', 'RPC is turned off on this server');
    const r = await this.requireRoom(p, room);
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'participant.rpc',
        target,
        details: { method: i.method, payloadBytes: i.payload.length },
      },
      async () => {
        const c = this.client(p) as unknown as TwirpClient;
        const req = new PerformRpcRequest({
          room: r.name,
          destinationIdentity: identity,
          method: i.method,
          payload: i.payload,
          responseTimeoutMs: i.responseTimeoutMs,
        });
        const data = await this.d.livekit.call(async () =>
          c.rpc.request(
            'RoomService',
            'PerformRpc',
            req.toJson(),
            await c.authHeader({ roomAdmin: true, room: r.name }),
          ),
        );
        return {
          payload: PerformRpcResponse.fromJson(data as never, { ignoreUnknownFields: true })
            .payload,
        };
      },
    );
  }
}
