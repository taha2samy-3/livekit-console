import { sql } from 'drizzle-orm';
import {
  DirectFileOutput,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptionsPreset,
  S3Upload,
  StreamOutput,
  StreamProtocol,
  type EgressInfo,
} from '@livekit/protocol';
import {
  egressPresetInputSchema,
  startEgressSchema,
  updateLayoutSchema,
  updateStreamSchema,
  type EgressDto,
  type EgressPresetDto,
  type EgressPresetInput,
  type StartEgressInput,
} from '@lkc/shared';
import type { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import { egressType, epochToDate } from '../events/webhooks.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import { objectKey, type ObjectStore } from '../storage/s3.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';
import { toTarget, type StorageService } from './storage.js';

type EgressInput = z.infer<typeof startEgressSchema>;

/** doc/13: a stream key is a secret. Keep scheme, host and path, hide the last segment. */
export function maskStreamUrl(url: string): string {
  const m = /^(rtmps?:\/\/[^/]+(?:\/[^/]+)*?)\/([^/]+)$/.exec(url);
  return m ? `${m[1]}/****` : url.replace(/[^/]+$/, '****');
}

/** `room/2026-12-18T10-00-00Z.mp4` under the target prefix: sortable and unique per start. */
export function recordingKey(prefix: string, room: string, at = new Date()): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-');
  return objectKey({ pathPrefix: prefix }, `${room}/${stamp}.mp4`);
}

type JobRow = {
  egress_id: string;
  room_name: string | null;
  type: string;
  status: string;
  request: { streamUrls?: string[]; storageTargetId?: string } | null;
  started_by_sub: string | null;
  started_at: Date | string | null;
  ended_at: Date | string | null;
  error: string | null;
};

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

const jobDto = (r: JobRow): EgressDto => ({
  egressId: r.egress_id,
  room: r.room_name,
  type: r.type,
  status: r.status,
  startedBy: r.started_by_sub,
  startedAt: iso(r.started_at),
  endedAt: iso(r.ended_at),
  error: r.error,
  streams: r.request?.streamUrls ?? [],
  storageTargetId: r.request?.storageTargetId ?? null,
});

type PresetRow = {
  id: string;
  name: string;
  type: EgressPresetDto['type'];
  options: EgressPresetDto['options'] & { output?: EgressPresetDto['output'] };
  created_at: Date | string;
};

const presetDto = (r: PresetRow): EgressPresetDto => {
  const { output, ...options } = r.options ?? {};
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    options,
    output: output ?? {},
    createdAt: new Date(r.created_at).toISOString(),
  };
};

export type EgressServiceDeps = {
  db: Db;
  livekit: LiveKitAdapter;
  storage: StorageService;
  store: ObjectStore;
  audit: AuditWriter;
};

/** P2-02. The Console only sends requests and keeps state; LiveKit Egress records and uploads. */
export class EgressService {
  constructor(private readonly d: EgressServiceDeps) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private client(p: ProjectContext) {
    return this.d.livekit.egress(p.connection);
  }

  async list(
    actor: Actor,
    p: ProjectContext,
    q: { status: 'active' | 'ended' | 'all'; room?: string | undefined; limit: number },
  ): Promise<EgressDto[]> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:read', 'egress.list');
    const conds = [sql`project_id = ${p.id}`];
    if (q.status === 'active') conds.push(sql`ended_at IS NULL`);
    if (q.status === 'ended') conds.push(sql`ended_at IS NOT NULL`);
    if (q.room) conds.push(sql`room_name = ${q.room}`);
    const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
      tx.execute<JobRow>(sql`
        SELECT * FROM egress_jobs WHERE ${sql.join(conds, sql` AND `)}
        ORDER BY coalesce(started_at, updated_at) DESC LIMIT ${q.limit}`),
    );
    return res.rows.map(jobDto);
  }

  private async requireJob(actor: Actor, p: ProjectContext, egressId: string): Promise<JobRow> {
    const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
      tx.execute<JobRow>(
        sql`SELECT * FROM egress_jobs WHERE project_id = ${p.id} AND egress_id = ${egressId}`,
      ),
    );
    if (!res.rows[0]) throw notFound('Egress');
    return res.rows[0];
  }

  /** Merges a preset under the request: explicit fields win. */
  private async withPreset(
    actor: Actor,
    p: ProjectContext,
    input: EgressInput,
  ): Promise<EgressInput> {
    if (!input.presetId) return input;
    const preset = (await this.presets(actor, p)).find((x) => x.id === input.presetId);
    if (!preset) throw notFound('Preset');
    if (preset.type !== input.type)
      throw new ServiceError(
        'validation',
        'Invalid request',
        'The preset is for another egress type',
      );
    return {
      ...input,
      options: { ...preset.options, ...input.options },
      output: {
        storageTargetId: input.output.storageTargetId ?? preset.output.storageTargetId,
        streamUrls: input.output.streamUrls,
      },
    };
  }

  async start(actor: Actor, p: ProjectContext, raw: StartEgressInput): Promise<EgressDto> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.start');
    const input = await this.withPreset(actor, p, startEgressSchema.parse(raw));
    const target = input.output.storageTargetId
      ? await this.d.storage.get(actor, p, input.output.storageTargetId)
      : null;
    const fullRoom = input.room ? toLiveKitRoom(p, input.room) : undefined;
    const filepath = target ? recordingKey(target.pathPrefix, input.room ?? 'web') : undefined;
    // What we keep and audit: never the S3 keys, and stream URLs masked.
    const sanitized = {
      type: input.type,
      room: input.room,
      url: input.url,
      identity: input.identity,
      options: input.options,
      storageTargetId: target?.id,
      filepath,
      streamUrls: input.output.streamUrls.map(maskStreamUrl),
      presetId: input.presetId,
    };
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'egress.start',
        target: { type: 'room', id: input.room ?? input.url ?? '' },
        details: sanitized,
      },
      async () => {
        const cred = target ? this.d.store.credentials(toTarget(target)) : undefined;
        const s3 =
          target && cred
            ? new S3Upload({
                accessKey: cred.accessKeyId,
                secret: cred.secretAccessKey,
                bucket: target.bucket,
                region: target.region,
                endpoint: target.endpoint ?? '',
                forcePathStyle: target.forcePathStyle,
              })
            : undefined;
        const file =
          s3 && filepath
            ? new EncodedFileOutput({
                fileType: EncodedFileType.MP4,
                filepath,
                output: { case: 's3', value: s3 },
              })
            : undefined;
        const stream = input.output.streamUrls.length
          ? new StreamOutput({ protocol: StreamProtocol.RTMP, urls: input.output.streamUrls })
          : undefined;
        const outputs = { ...(file ? { file } : {}), ...(stream ? { stream } : {}) };
        const encodingOptions =
          input.options.encoding !== undefined
            ? EncodingOptionsPreset[input.options.encoding]
            : undefined;
        const enc = encodingOptions !== undefined ? { encodingOptions } : {};
        const c = this.client(p);
        let info: EgressInfo;
        switch (input.type) {
          case 'room_composite':
            info = await this.d.livekit.call(() =>
              c.startRoomCompositeEgress(fullRoom!, outputs, {
                ...(input.options.layout ? { layout: input.options.layout } : {}),
                ...(input.options.audioOnly ? { audioOnly: true } : {}),
                ...(input.options.videoOnly ? { videoOnly: true } : {}),
                ...enc,
              }),
            );
            break;
          case 'web':
            info = await this.d.livekit.call(() =>
              c.startWebEgress(input.url!, outputs, {
                ...(input.options.audioOnly ? { audioOnly: true } : {}),
                ...(input.options.videoOnly ? { videoOnly: true } : {}),
                ...enc,
              }),
            );
            break;
          case 'participant':
            info = await this.d.livekit.call(() =>
              c.startParticipantEgress(fullRoom!, input.identity!, outputs, enc),
            );
            break;
          case 'track_composite':
            info = await this.d.livekit.call(() =>
              c.startTrackCompositeEgress(fullRoom!, outputs, {
                ...(input.audioTrackId ? { audioTrackId: input.audioTrackId } : {}),
                ...(input.videoTrackId ? { videoTrackId: input.videoTrackId } : {}),
                ...enc,
              }),
            );
            break;
          case 'track':
            info = await this.d.livekit.call(() =>
              c.startTrackEgress(
                fullRoom!,
                new DirectFileOutput({ filepath: filepath!, output: { case: 's3', value: s3! } }),
                input.trackId!,
              ),
            );
            break;
        }
        // The webhook may already have inserted the row: keep its status, add who and what.
        const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
          tx.execute<JobRow>(sql`
            INSERT INTO egress_jobs (egress_id, project_id, room_name, type, status, request, started_by_sub, started_at)
            VALUES (${info.egressId}, ${p.id}, ${input.room ?? null}, ${egressType(info.request.case) === 'unknown' ? input.type : egressType(info.request.case)},
                    ${EgressStatus[info.status] ?? 'EGRESS_STARTING'}, ${JSON.stringify(sanitized)}::jsonb, ${actor.sub},
                    ${epochToDate(info.startedAt) ?? new Date()})
            ON CONFLICT (egress_id) DO UPDATE SET request = EXCLUDED.request, started_by_sub = EXCLUDED.started_by_sub
            RETURNING *`),
        );
        return jobDto(res.rows[0]!);
      },
    );
  }

  async stop(actor: Actor, p: ProjectContext, egressId: string): Promise<void> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.stop', {
      type: 'egress',
      id: egressId,
    });
    await this.requireJob(actor, p, egressId);
    await audited(
      this.d.audit,
      { actor, projectId: p.id, action: 'egress.stop', target: { type: 'egress', id: egressId } },
      () => this.d.livekit.call(() => this.client(p).stopEgress(egressId)),
    );
  }

  async updateLayout(
    actor: Actor,
    p: ProjectContext,
    egressId: string,
    raw: unknown,
  ): Promise<void> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.layout', {
      type: 'egress',
      id: egressId,
    });
    const { layout } = updateLayoutSchema.parse(raw);
    await this.requireJob(actor, p, egressId);
    await audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'egress.layout',
        target: { type: 'egress', id: egressId },
        details: { layout },
      },
      () => this.d.livekit.call(() => this.client(p).updateLayout(egressId, layout)),
    );
  }

  async updateStream(
    actor: Actor,
    p: ProjectContext,
    egressId: string,
    raw: unknown,
  ): Promise<void> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.stream', {
      type: 'egress',
      id: egressId,
    });
    const { add, remove } = updateStreamSchema.parse(raw);
    const job = await this.requireJob(actor, p, egressId);
    await audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'egress.stream',
        target: { type: 'egress', id: egressId },
        details: { add: add.map(maskStreamUrl), remove: remove.map(maskStreamUrl) },
      },
      async () => {
        await this.d.livekit.call(() => this.client(p).updateStream(egressId, add, remove));
        const masked = new Set(remove.map(maskStreamUrl));
        const streams = [
          ...(job.request?.streamUrls ?? []).filter((u) => !masked.has(u)),
          ...add.map(maskStreamUrl),
        ];
        await scoped(this.d.db, this.scope(actor, p), (tx) =>
          tx.execute(sql`
            UPDATE egress_jobs SET request = jsonb_set(coalesce(request, '{}'), '{streamUrls}', ${JSON.stringify(streams)}::jsonb)
            WHERE project_id = ${p.id} AND egress_id = ${egressId}`),
        );
      },
    );
  }

  // ───── Presets ─────

  async presets(actor: Actor, p: ProjectContext): Promise<EgressPresetDto[]> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:read', 'egress.preset.list');
    const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
      tx.execute<PresetRow>(
        sql`SELECT * FROM egress_presets WHERE project_id = ${p.id} ORDER BY name`,
      ),
    );
    return res.rows.map(presetDto);
  }

  async createPreset(
    actor: Actor,
    p: ProjectContext,
    raw: EgressPresetInput,
  ): Promise<EgressPresetDto> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.preset.create');
    const input = egressPresetInputSchema.parse(raw);
    if (input.output.storageTargetId)
      await this.d.storage.get(actor, p, input.output.storageTargetId);
    const stored = { ...input.options, output: input.output };
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'egress.preset.create',
        target: { type: 'preset', id: input.name },
        details: { ...input },
      },
      async () => {
        try {
          const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
            tx.execute<PresetRow>(sql`
              INSERT INTO egress_presets (project_id, name, type, options, created_by_sub)
              VALUES (${p.id}, ${input.name}, ${input.type}, ${JSON.stringify(stored)}::jsonb, ${actor.sub})
              RETURNING *`),
          );
          return presetDto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A preset with this name exists');
          throw err;
        }
      },
    );
  }

  async updatePreset(
    actor: Actor,
    p: ProjectContext,
    id: string,
    raw: EgressPresetInput,
  ): Promise<EgressPresetDto> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.preset.update', {
      type: 'preset',
      id,
    });
    const input = egressPresetInputSchema.parse(raw);
    if (input.output.storageTargetId)
      await this.d.storage.get(actor, p, input.output.storageTargetId);
    const stored = { ...input.options, output: input.output };
    return audited(
      this.d.audit,
      {
        actor,
        projectId: p.id,
        action: 'egress.preset.update',
        target: { type: 'preset', id },
        details: { ...input },
      },
      async () => {
        try {
          const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
            tx.execute<PresetRow>(sql`
              UPDATE egress_presets SET name = ${input.name}, type = ${input.type},
                options = ${JSON.stringify(stored)}::jsonb
              WHERE project_id = ${p.id} AND id = ${id}::uuid RETURNING *`),
          );
          if (!res.rows[0]) throw notFound('Preset');
          return presetDto(res.rows[0]);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A preset with this name exists');
          throw err;
        }
      },
    );
  }

  async deletePreset(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.d.audit, actor, p.id, 'egress:write', 'egress.preset.delete', {
      type: 'preset',
      id,
    });
    await audited(
      this.d.audit,
      { actor, projectId: p.id, action: 'egress.preset.delete', target: { type: 'preset', id } },
      async () => {
        const res = await scoped(this.d.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM egress_presets WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
        if (!res.rowCount) throw notFound('Preset');
      },
    );
  }
}

/** Room name inside the project for an egress, or null when the egress is not ours. */
export const egressRoom = (p: ProjectContext, info: EgressInfo) =>
  info.roomName ? fromLiveKitRoom(p, info.roomName) : null;
