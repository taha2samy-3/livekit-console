import { sql } from 'drizzle-orm';
import {
  ParticipantInfo_Kind,
  RoomAgentDispatch,
  TrackType,
  RoomConfiguration,
  SIPTransport,
  type SIPDispatchRuleInfo,
  type SIPInboundTrunkInfo,
  type SIPOutboundTrunkInfo,
} from '@livekit/protocol';
import {
  dispatchRuleInputSchema,
  inboundTrunkInputSchema,
  outboundCallSchema,
  outboundTrunkInputSchema,
  testCallSchema,
  transferSchema,
  type DispatchRuleDto,
  type DispatchRuleInput,
  type InboundTrunkInput,
  type OutboundCallInput,
  type OutboundTrunkInput,
  type SipCallDto,
  type SipTrunkDto,
  type TestCallStep,
} from '@lkc/shared';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';
import { fromLiveKitRoom, toLiveKitRoom } from './roomScope.js';

type ResourceType = 'inbound_trunk' | 'outbound_trunk' | 'dispatch_rule';

/**
 * doc/06 §2.9: numbers are partly masked unless the viewer may change SIP (`sip:write`).
 * `+201001234567` → `+20…4567`. Logs and audit always get the masked form.
 */
export function maskNumber(n: string | null | undefined): string | null {
  if (!n) return n ?? null;
  const digits = n.replace(/[^\d+]/g, '');
  if (digits.length <= 6) return '…' + digits.slice(-2);
  return `${digits.slice(0, 3)}…${digits.slice(-4)}`;
}

const TRANSPORT: Record<'auto' | 'udp' | 'tcp' | 'tls', SIPTransport> = {
  auto: SIPTransport.SIP_TRANSPORT_AUTO,
  udp: SIPTransport.SIP_TRANSPORT_UDP,
  tcp: SIPTransport.SIP_TRANSPORT_TCP,
  tls: SIPTransport.SIP_TRANSPORT_TLS,
};

export function inboundDto(t: SIPInboundTrunkInfo): SipTrunkDto {
  return {
    id: t.sipTrunkId,
    direction: 'inbound',
    name: t.name,
    numbers: t.numbers,
    address: null,
    allowedAddresses: t.allowedAddresses,
    hasAuth: !!(t.authUsername || t.authPassword),
  };
}

export function outboundDto(t: SIPOutboundTrunkInfo): SipTrunkDto {
  return {
    id: t.sipTrunkId,
    direction: 'outbound',
    name: t.name,
    numbers: t.numbers,
    address: t.address,
    allowedAddresses: [],
    hasAuth: !!(t.authUsername || t.authPassword),
  };
}

/** Rule → DTO with the project prefix removed (R6). */
export function ruleDto(p: ProjectContext, r: SIPDispatchRuleInfo): DispatchRuleDto {
  const rule = r.rule?.rule;
  const strip = (full: string) =>
    full.startsWith(p.roomPrefix) ? full.slice(p.roomPrefix.length) : full;
  const base = {
    id: r.sipDispatchRuleId,
    name: r.name,
    trunkIds: r.trunkIds,
    hidePhoneNumber: r.hidePhoneNumber,
    agentName: r.roomConfig?.agents[0]?.agentName || null,
  };
  switch (rule?.case) {
    case 'dispatchRuleDirect':
      return {
        ...base,
        type: 'direct',
        target: strip(rule.value.roomName),
        hasPin: !!rule.value.pin,
      };
    case 'dispatchRuleIndividual':
      return {
        ...base,
        type: 'individual',
        target: strip(rule.value.roomPrefix),
        hasPin: !!rule.value.pin,
      };
    case 'dispatchRuleCallee':
      return {
        ...base,
        type: 'callee',
        target: strip(rule.value.roomPrefix),
        hasPin: !!rule.value.pin,
      };
    default:
      return { ...base, type: 'unknown', target: '', hasPin: false };
  }
}

type CallRow = {
  id: string;
  sip_call_id: string;
  direction: 'inbound' | 'outbound';
  trunk_id: string | null;
  from_number: string | null;
  to_number: string | null;
  room_name: string | null;
  participant_identity: string | null;
  status: string;
  started_at: Date | string;
  ended_at: Date | string | null;
  end_reason: string | null;
};

/**
 * P2-05 SIP. LiveKit has no projects: `sip_ownership` is the only link, and every list is
 * filtered by it. Trunk credentials are write-only. Rooms always carry the project prefix.
 */
export class SipService {
  constructor(
    private readonly db: Db,
    private readonly livekit: LiveKitAdapter,
    private readonly audit: AuditWriter,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  private client(p: ProjectContext) {
    return this.livekit.sip(p.connection);
  }

  async owned(actor: Actor, p: ProjectContext, type: ResourceType): Promise<string[]> {
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<{ resource_id: string }>(
        sql`SELECT resource_id FROM sip_ownership WHERE project_id = ${p.id} AND resource_type = ${type}`,
      ),
    );
    return res.rows.map((r) => r.resource_id);
  }

  private async requireOwned(actor: Actor, p: ProjectContext, type: ResourceType, id: string) {
    if (!(await this.owned(actor, p, type)).includes(id)) throw notFound('SIP resource');
  }

  private async own(actor: Actor, p: ProjectContext, type: ResourceType, id: string) {
    await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute(sql`
        INSERT INTO sip_ownership (resource_id, resource_type, project_id, created_by_sub)
        VALUES (${id}, ${type}, ${p.id}, ${actor.sub})`),
    );
  }

  private async disown(actor: Actor, p: ProjectContext, id: string) {
    await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute(sql`DELETE FROM sip_ownership WHERE project_id = ${p.id} AND resource_id = ${id}`),
    );
  }

  // ───── Trunks ─────

  async listTrunks(actor: Actor, p: ProjectContext): Promise<SipTrunkDto[]> {
    await assertPermission(this.audit, actor, p.id, 'sip:read', 'sip.trunk.list');
    const [inIds, outIds] = await Promise.all([
      this.owned(actor, p, 'inbound_trunk'),
      this.owned(actor, p, 'outbound_trunk'),
    ]);
    const c = this.client(p);
    const [inbound, outbound] = await Promise.all([
      inIds.length
        ? this.livekit.call(() => c.listSipInboundTrunk({ trunkIds: inIds }))
        : Promise.resolve([]),
      outIds.length
        ? this.livekit.call(() => c.listSipOutboundTrunk({ trunkIds: outIds }))
        : Promise.resolve([]),
    ]);
    // Defence in depth: LiveKit filters by id, we filter again.
    return [
      ...inbound.filter((t) => inIds.includes(t.sipTrunkId)).map(inboundDto),
      ...outbound.filter((t) => outIds.includes(t.sipTrunkId)).map(outboundDto),
    ];
  }

  async createInbound(
    actor: Actor,
    p: ProjectContext,
    raw: InboundTrunkInput,
  ): Promise<SipTrunkDto> {
    await assertPermission(this.audit, actor, p.id, 'sip:write', 'sip.trunk.create');
    const i = inboundTrunkInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'sip.trunk.create',
        target: { type: 'sip_trunk', id: i.name },
        details: {
          direction: 'inbound',
          name: i.name,
          numbers: i.numbers.map(maskNumber),
          allowedAddresses: i.allowedAddresses,
          auth: !!i.authUsername,
        },
      },
      async () => {
        const t = await this.livekit.call(() =>
          this.client(p).createSipInboundTrunk(i.name, i.numbers, {
            allowedAddresses: i.allowedAddresses,
            allowedNumbers: i.allowedNumbers,
            ...(i.authUsername ? { authUsername: i.authUsername } : {}),
            ...(i.authPassword ? { authPassword: i.authPassword } : {}),
          }),
        );
        await this.own(actor, p, 'inbound_trunk', t.sipTrunkId);
        return inboundDto(t);
      },
    );
  }

  async createOutbound(
    actor: Actor,
    p: ProjectContext,
    raw: OutboundTrunkInput,
  ): Promise<SipTrunkDto> {
    await assertPermission(this.audit, actor, p.id, 'sip:write', 'sip.trunk.create');
    const i = outboundTrunkInputSchema.parse(raw);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'sip.trunk.create',
        target: { type: 'sip_trunk', id: i.name },
        details: {
          direction: 'outbound',
          name: i.name,
          address: i.address,
          numbers: i.numbers.map(maskNumber),
          transport: i.transport,
          auth: !!i.authUsername,
        },
      },
      async () => {
        const t = await this.livekit.call(() =>
          this.client(p).createSipOutboundTrunk(i.name, i.address, i.numbers, {
            transport: TRANSPORT[i.transport],
            ...(i.authUsername ? { authUsername: i.authUsername } : {}),
            ...(i.authPassword ? { authPassword: i.authPassword } : {}),
          }),
        );
        await this.own(actor, p, 'outbound_trunk', t.sipTrunkId);
        return outboundDto(t);
      },
    );
  }

  async deleteTrunk(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'sip:write', 'sip.trunk.delete', {
      type: 'sip_trunk',
      id,
    });
    const ins = await this.owned(actor, p, 'inbound_trunk');
    const outs = await this.owned(actor, p, 'outbound_trunk');
    if (!ins.includes(id) && !outs.includes(id)) throw notFound('SIP trunk');
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'sip.trunk.delete', target: { type: 'sip_trunk', id } },
      async () => {
        await this.livekit
          .call(() => this.client(p).deleteSipTrunk(id))
          .catch((err: { kind?: string }) => {
            if (err.kind !== 'not-found') throw err;
          });
        await this.disown(actor, p, id);
      },
    );
  }

  // ───── Dispatch rules ─────

  async listRules(actor: Actor, p: ProjectContext): Promise<DispatchRuleDto[]> {
    await assertPermission(this.audit, actor, p.id, 'sip:read', 'sip.rule.list');
    const ids = await this.owned(actor, p, 'dispatch_rule');
    if (!ids.length) return [];
    const rules = await this.livekit.call(() =>
      this.client(p).listSipDispatchRule({ dispatchRuleIds: ids }),
    );
    return rules.filter((r) => ids.includes(r.sipDispatchRuleId)).map((r) => ruleDto(p, r));
  }

  async createRule(
    actor: Actor,
    p: ProjectContext,
    raw: DispatchRuleInput,
  ): Promise<DispatchRuleDto> {
    await assertPermission(this.audit, actor, p.id, 'sip:write', 'sip.rule.create');
    const i = dispatchRuleInputSchema.parse(raw);
    // Only this project's inbound trunks may feed its rules.
    const mine = await this.owned(actor, p, 'inbound_trunk');
    const foreign = i.trunkIds.filter((t) => !mine.includes(t));
    if (foreign.length) throw notFound('SIP trunk');
    if (i.trunkIds.length === 0)
      throw new ServiceError(
        'validation',
        'Invalid request',
        'Pick at least one inbound trunk of this project',
      );
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'sip.rule.create',
        target: { type: 'sip_rule', id: i.name },
        details: { ...i, pin: i.pin ? '[set]' : undefined },
      },
      async () => {
        // The prefix is forced: a rule can never route calls into another project's rooms.
        const rule =
          i.type === 'direct'
            ? {
                type: 'direct' as const,
                roomName: toLiveKitRoom(p, i.room!),
                ...(i.pin ? { pin: i.pin } : {}),
              }
            : {
                type: i.type,
                roomPrefix: p.roomPrefix + i.roomSuffix,
                ...(i.pin ? { pin: i.pin } : {}),
              };
        const r = await this.livekit.call(() =>
          this.client(p).createSipDispatchRule(rule, {
            name: i.name,
            trunkIds: i.trunkIds,
            hidePhoneNumber: i.hidePhoneNumber,
            ...(i.agentName
              ? {
                  roomConfig: new RoomConfiguration({
                    agents: [new RoomAgentDispatch({ agentName: i.agentName })],
                  }),
                }
              : {}),
          }),
        );
        await this.own(actor, p, 'dispatch_rule', r.sipDispatchRuleId);
        return ruleDto(p, r);
      },
    );
  }

  async deleteRule(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'sip:write', 'sip.rule.delete', {
      type: 'sip_rule',
      id,
    });
    await this.requireOwned(actor, p, 'dispatch_rule', id);
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'sip.rule.delete', target: { type: 'sip_rule', id } },
      async () => {
        await this.livekit
          .call(() => this.client(p).deleteSipDispatchRule(id))
          .catch((err: { kind?: string }) => {
            if (err.kind !== 'not-found') throw err;
          });
        await this.disown(actor, p, id);
      },
    );
  }

  // ───── Calls ─────

  async listCalls(
    actor: Actor,
    p: ProjectContext,
    q: { state: 'live' | 'ended' | 'all'; limit: number },
  ): Promise<SipCallDto[]> {
    await assertPermission(this.audit, actor, p.id, 'sip:read', 'sip.call.list');
    const conds = [sql`project_id = ${p.id}`];
    if (q.state === 'live') conds.push(sql`ended_at IS NULL`);
    if (q.state === 'ended') conds.push(sql`ended_at IS NOT NULL`);
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<CallRow>(sql`
        SELECT * FROM sip_calls WHERE ${sql.join(conds, sql` AND `)}
        ORDER BY started_at DESC LIMIT ${q.limit}`),
    );
    const full = actor.permissions.has('sip:write');
    const num = (n: string | null) => (full ? n : maskNumber(n));
    return res.rows.map((r) => ({
      id: r.id,
      sipCallId: r.sip_call_id,
      direction: r.direction,
      trunkId: r.trunk_id,
      from: num(r.from_number),
      to: num(r.to_number),
      room: r.room_name,
      participantIdentity: r.participant_identity,
      status: r.status,
      startedAt: new Date(r.started_at).toISOString(),
      endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
      endReason: r.end_reason,
    }));
  }

  /** Dial out into a room of this project (`sip:call`). The number is audited masked. */
  async call(
    actor: Actor,
    p: ProjectContext,
    raw: OutboundCallInput,
  ): Promise<{ sipCallId: string; participantIdentity: string; room: string }> {
    await assertPermission(this.audit, actor, p.id, 'sip:call', 'sip.call.create');
    const i = outboundCallSchema.parse(raw);
    await this.requireOwned(actor, p, 'outbound_trunk', i.trunkId);
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'sip.call.create',
        target: { type: 'room', id: i.room },
        details: { trunkId: i.trunkId, number: maskNumber(i.number), agentName: i.agentName },
      },
      async () => {
        const full = toLiveKitRoom(p, i.room);
        if (i.agentName)
          await this.livekit.call(() =>
            this.livekit.agentDispatch(p.connection).createDispatch(full, i.agentName!),
          );
        const res = await this.livekit.call(() =>
          this.client(p).createSipParticipant(i.trunkId, i.number, full, {
            ...(i.participantIdentity ? { participantIdentity: i.participantIdentity } : {}),
            waitUntilAnswered: i.waitUntilAnswered,
          }),
        );
        return {
          sipCallId: res.sipCallId,
          participantIdentity: res.participantIdentity,
          room: fromLiveKitRoom(p, res.roomName) ?? i.room,
        };
      },
    );
  }

  async transfer(actor: Actor, p: ProjectContext, raw: unknown): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'sip:call', 'sip.call.transfer');
    const i = transferSchema.parse(raw);
    await audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'sip.call.transfer',
        target: { type: 'participant', id: i.identity },
        details: { room: i.room, transferTo: maskNumber(i.transferTo.replace(/^tel:/, '')) },
      },
      () =>
        this.livekit.call(() =>
          this.client(p).transferSipParticipant(toLiveKitRoom(p, i.room), i.identity, i.transferTo),
        ),
    );
  }

  // ───── Test call wizard (D11) ─────

  /**
   * Checks the configuration first (trunk for the number, rule for the trunk), then waits for a
   * real call to that number and follows it: room created, participant joined, agent, audio.
   * Every step says why it failed. `emit` streams steps to the browser (SSE).
   */
  /** Checked before the SSE stream opens, so a denial is a plain 403. */
  async assertCanTestCall(actor: Actor, p: ProjectContext): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'sip:call', 'sip.test_call');
  }

  async testCall(
    actor: Actor,
    p: ProjectContext,
    raw: unknown,
    emit: (s: TestCallStep) => void,
    signal: AbortSignal,
    pollMs = 1000,
  ): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'sip:call', 'sip.test_call');
    const i = testCallSchema.parse(raw);
    const startedAt = new Date();
    await this.audit.write({
      actor,
      projectId: p.id,
      action: 'sip.test_call',
      targetType: 'number',
      targetId: maskNumber(i.number) ?? '',
      result: 'success',
    });
    const c = this.client(p);
    const fail = (step: TestCallStep['step'], detail: string) => {
      emit({ step, status: 'fail', detail });
      const rest = (['trunk', 'rule', 'room', 'participant', 'agent', 'audio'] as const).slice(
        (['trunk', 'rule', 'room', 'participant', 'agent', 'audio'] as const).indexOf(step) + 1,
      );
      for (const s of rest) emit({ step: s, status: 'skip', detail: '' });
    };

    // 1. A trunk of this project accepts the number (an empty list accepts any number).
    const inIds = await this.owned(actor, p, 'inbound_trunk');
    const trunks = inIds.length
      ? await this.livekit.call(() => c.listSipInboundTrunk({ trunkIds: inIds }))
      : [];
    const trunk =
      trunks.find((t) => t.numbers.includes(i.number)) ??
      trunks.find((t) => t.numbers.length === 0);
    if (!trunk)
      return fail(
        'trunk',
        trunks.length
          ? `No inbound trunk of this project lists ${maskNumber(i.number)}`
          : 'This project has no inbound trunk',
      );
    emit({ step: 'trunk', status: 'ok', detail: trunk.name });

    // 2. A rule of this project takes calls from that trunk.
    const ruleIds = await this.owned(actor, p, 'dispatch_rule');
    const rules = ruleIds.length
      ? await this.livekit.call(() => c.listSipDispatchRule({ dispatchRuleIds: ruleIds }))
      : [];
    const rule = rules.find(
      (r) => r.trunkIds.includes(trunk.sipTrunkId) || r.trunkIds.length === 0,
    );
    if (!rule) return fail('rule', `No dispatch rule of this project uses trunk "${trunk.name}"`);
    const dto = ruleDto(p, rule);
    emit({ step: 'rule', status: 'ok', detail: `${dto.name} → ${dto.type} ${dto.target}` });

    // 3–6. Wait for the call to that number to arrive and follow it.
    emit({ step: 'room', status: 'wait', detail: `Call ${i.number} now` });
    const deadline = Date.now() + i.waitSeconds * 1000;
    let call: CallRow | undefined;
    while (!signal.aborted && Date.now() < deadline) {
      const res = await scoped(this.db, this.scope(actor, p), (tx) =>
        tx.execute<CallRow>(sql`
          SELECT * FROM sip_calls WHERE project_id = ${p.id} AND direction = 'inbound'
            AND to_number = ${i.number} AND started_at >= ${startedAt.toISOString()}::timestamptz - interval '5 seconds'
          ORDER BY started_at DESC LIMIT 1`),
      );
      call = res.rows[0];
      if (call) break;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    if (signal.aborted) return;
    if (!call?.room_name)
      return fail('room', `No call to ${maskNumber(i.number)} arrived within ${i.waitSeconds}s`);
    emit({ step: 'room', status: 'ok', detail: call.room_name });
    emit({ step: 'participant', status: 'ok', detail: call.participant_identity ?? '' });

    // The room as LiveKit sees it now: agent and audio.
    const full = toLiveKitRoom(p, call.room_name);
    let agentSeen = false;
    let audioSeen = false;
    const until = Date.now() + 15_000;
    while (!signal.aborted && Date.now() < until && !(agentSeen && audioSeen)) {
      const people = await this.livekit
        .call(() => this.livekit.rooms(p.connection).listParticipants(full))
        .catch(() => []);
      agentSeen ||= people.some((x) => x.kind === ParticipantInfo_Kind.AGENT);
      audioSeen ||= people.some(
        (x) =>
          x.identity === call!.participant_identity &&
          x.tracks.some((t) => t.type === TrackType.AUDIO),
      );
      if (!(agentSeen && audioSeen)) await new Promise((r) => setTimeout(r, pollMs));
    }
    emit(
      dto.agentName
        ? agentSeen
          ? { step: 'agent', status: 'ok', detail: dto.agentName }
          : { step: 'agent', status: 'fail', detail: `Agent "${dto.agentName}" did not join` }
        : { step: 'agent', status: 'skip', detail: 'The rule dispatches no agent' },
    );
    emit(
      audioSeen
        ? { step: 'audio', status: 'ok', detail: 'The caller publishes audio' }
        : {
            step: 'audio',
            status: 'fail',
            detail: 'The caller has no audio track (RTP not reaching LiveKit?)',
          },
    );
  }
}
