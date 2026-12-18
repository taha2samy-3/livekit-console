import { describe, expect, it } from 'vitest';
import { ParticipantInfo, Room } from '@livekit/protocol';
import { deprovisionedUsers, type AdminEvent } from '../auth/keycloakAdmin.js';
import type { SessionStore } from '../auth/sessions.js';
import { LiveKitAdapter } from '../livekit/adapter.js';
import { FakeRegistry, MemoryAudit, silentLog } from '../test/fakes.js';
import { Deprovisioner } from './deprovision.js';

const SUB_OK = '0193f001-0000-7000-8000-000000000001';
const SUB_OFF = '0193f001-0000-7000-8000-000000000002';
const SUB_GONE = '0193f001-0000-7000-8000-000000000003';

describe('deprovisionedUsers', () => {
  const ev = (o: Partial<AdminEvent>): AdminEvent => ({
    time: 1,
    operationType: 'UPDATE',
    resourceType: 'USER',
    resourcePath: `users/${SUB_OFF}`,
    ...o,
  });
  it('picks deletes and disables only', () => {
    const subs = deprovisionedUsers([
      ev({ representation: '{"enabled":false}' }),
      ev({ resourcePath: `users/${SUB_OK}`, representation: '{"enabled":true}' }),
      ev({ resourcePath: `users/${SUB_GONE}`, operationType: 'DELETE' }),
      ev({ resourcePath: `users/${SUB_OK}/groups/x`, operationType: 'DELETE' }),
      ev({ resourceType: 'GROUP', resourcePath: `groups/${SUB_OK}`, operationType: 'DELETE' }),
      ev({ representation: 'not json' }),
    ]);
    expect(subs.sort()).toEqual([SUB_OFF, SUB_GONE].sort());
  });
});

/** Rooms hold one participant per sub; records removals. */
class Lk extends LiveKitAdapter {
  removed: string[] = [];
  unreachable = false;
  override rooms() {
    const people = [SUB_OK, SUB_OFF, SUB_GONE].map(
      (identity) => new ParticipantInfo({ identity, attributes: {} }),
    );
    const kcAttr = new ParticipantInfo({
      identity: 'legacy-app-user',
      attributes: { kc_sub: SUB_OFF },
    });
    return {
      listRooms: async () => {
        if (this.unreachable) throw new Error('down');
        return [new Room({ sid: 'RM_1', name: 'support--r1' })];
      },
      listParticipants: async () => [...people, kcAttr],
      removeParticipant: async (_room: string, identity: string) =>
        void this.removed.push(identity),
    } as never;
  }
}

function make(users: Record<string, { enabled: boolean } | null | 'error'>) {
  const lk = new Lk();
  const audit = new MemoryAudit();
  const deleted: string[] = [];
  const d = new Deprovisioner({
    pool: null as never,
    registry: new FakeRegistry(),
    livekit: lk,
    sessions: {
      deleteBy: async (m: { sub?: string }) => (deleted.push(m.sub ?? ''), 1),
    } as unknown as SessionStore,
    audit,
    keycloak: {
      getUser: async (id: string) => {
        const u = users[id];
        if (u === 'error') throw new Error('500');
        return u ?? null;
      },
      userEvents: async () => [],
    },
    log: silentLog,
  });
  return { d, lk, audit, deleted };
}

describe('Deprovisioner', () => {
  it('removes a user by identity and by kc_sub attribute, ends sessions, audits per room', async () => {
    const { d, lk, audit, deleted } = make({});
    const res = await d.deprovision(SUB_OFF, 'event');
    expect(lk.removed.sort()).toEqual(['legacy-app-user', SUB_OFF].sort());
    expect(deleted).toEqual([SUB_OFF]);
    expect(res.removedFrom).toEqual(['r1', 'r1']);
    expect(
      audit.entries.every((e) => e.action === 'participant.deprovision' && e.result === 'success'),
    ).toBe(true);
    expect(audit.entries[0]?.details).toMatchObject({ source: 'event', room: 'r1' });
  });

  it('reconcile kicks disabled and missing users, keeps active ones', async () => {
    const { d, lk } = make({
      [SUB_OK]: { enabled: true },
      [SUB_OFF]: { enabled: false },
      [SUB_GONE]: null,
    });
    const gone = await d.reconcile();
    expect(gone.sort()).toEqual([SUB_OFF, SUB_GONE].sort());
    expect(lk.removed).not.toContain(SUB_OK);
    expect(lk.removed).toContain(SUB_GONE);
  });

  it('reconcile never kicks anyone when Keycloak errors', async () => {
    const { d, lk } = make({ [SUB_OK]: 'error', [SUB_OFF]: 'error', [SUB_GONE]: 'error' });
    expect(await d.reconcile()).toEqual([]);
    expect(lk.removed).toEqual([]);
  });

  it('reconcile does nothing when LiveKit is unreachable', async () => {
    const { d, lk } = make({ [SUB_GONE]: null });
    lk.unreachable = true;
    expect(await d.reconcile()).toEqual([]);
    expect(lk.removed).toEqual([]);
  });
});

describe('Deprovisioner poll status', () => {
  function withKeycloak(userEvents: () => Promise<never[]>) {
    const writes: { key: string; value: { ok: boolean; error?: string } }[] = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.startsWith('SELECT')) return { rows: [] };
        writes.push({ key: String(params[0]), value: JSON.parse(String(params[1])) });
        return { rows: [] };
      },
    };
    const d = new Deprovisioner({
      pool: pool as never,
      registry: new FakeRegistry(),
      livekit: new Lk(),
      sessions: {} as unknown as SessionStore,
      audit: new MemoryAudit(),
      keycloak: { getUser: async () => null, userEvents },
      log: silentLog,
    });
    return { d, writes };
  }

  it('check() records a failure with the hint and never throws', async () => {
    const { d, writes } = withKeycloak(async () => {
      throw new Error('Keycloak admin-events failed: 401 service account rejected');
    });
    expect(await d.check()).toBe(false);
    expect(writes[0]).toMatchObject({
      key: 'deprovision.poll_status',
      value: { ok: false },
    });
    expect(writes[0]?.value.error).toContain('service account rejected');
  });

  it('pollEvents() records success, and records failure before rethrowing', async () => {
    const ok = withKeycloak(async () => []);
    await ok.d.pollEvents();
    expect(ok.writes.at(-1)?.value.ok).toBe(true);

    const bad = withKeycloak(async () => {
      throw new Error('boom');
    });
    await expect(bad.d.pollEvents()).rejects.toThrow('boom');
    expect(bad.writes.at(-1)?.value).toMatchObject({ ok: false });
  });
});
