import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { explorerQuerySchema, projectSettingsSchema } from '@lkc/shared';
import { aggSql, fieldExpr, filterSql, whereSql, ConsoleEventWriter } from './wideEvents.js';
import { diffKeys, readSettings } from './settings.js';
import { maskNumber } from './sip.js';
import { silentLog } from '../test/fakes.js';

const dialect = new PgDialect();
const render = (s: Parameters<PgDialect['sqlToQuery']>[0]) => dialect.sqlToQuery(s);

describe('Explorer SQL builder (IMP-039)', () => {
  it('maps fields to fixed expressions', () => {
    expect(render(fieldExpr('room')).sql).toBe('room_name');
    expect(render(fieldExpr('duration_ms')).sql).toBe('duration_ms');
    expect(render(fieldExpr('agent_name')).sql).toBe("(attrs->>'agent_name')");
  });

  it('never puts a value into the SQL text', () => {
    const evil = "x'); DROP TABLE wide_events; --";
    for (const op of ['eq', 'neq', 'contains', 'in'] as const) {
      const q = render(filterSql({ field: 'identity', op, value: op === 'in' ? [evil] : evil }));
      expect(q.sql).not.toContain('DROP');
      expect(JSON.stringify(q.params)).toContain('DROP');
    }
  });

  it('escapes LIKE wildcards in contains', () => {
    const q = render(filterSql({ field: 'room', op: 'contains', value: '50%_off' }));
    expect(q.params).toEqual(['%50\\%\\_off%']);
  });

  it('rejects non-numeric values for gt/lt', () => {
    expect(() => filterSql({ field: 'duration_ms', op: 'gt', value: 'abc' })).toThrow(
      expect.objectContaining({ detail: expect.stringMatching(/Numeric/) }),
    );
  });

  it('rejects field names outside the whitelist at the schema', () => {
    const bad = explorerQuerySchema.safeParse({
      type: 'participant.session',
      from: '2026-01-01T00:00:00Z',
      to: '2026-01-02T00:00:00Z',
      groupBy: ["kind'); --"],
    });
    expect(bad.success).toBe(false);
    expect(
      explorerQuerySchema.safeParse({
        type: 'participant.session',
        from: '2026-01-01T00:00:00Z',
        to: '2026-01-02T00:00:00Z',
        filters: [{ field: 'attrs', op: 'eq', value: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('builds the where clause with project, type and window as parameters', () => {
    const q = explorerQuerySchema.parse({
      type: 'participant.session',
      from: '2026-01-01T00:00:00Z',
      to: '2026-01-02T00:00:00Z',
      filters: [{ field: 'kind', op: 'eq', value: 'sip' }],
    });
    const r = render(whereSql('p-1', q));
    expect(r.sql).toMatch(/project_id = \$1 AND type = \$2/);
    expect(r.params).toEqual(['p-1', 'participant.session', q.from, q.to, 'sip']);
  });

  it('aggregations need a field except count', () => {
    expect(render(aggSql('count')).sql).toBe('count(*)');
    expect(() => aggSql('p95')).toThrow(
      expect.objectContaining({ detail: expect.stringMatching(/needs a field/) }),
    );
    expect(render(aggSql('p95', 'duration_ms')).sql).toContain('percentile_cont(0.95)');
  });
});

describe('ConsoleEventWriter (IMP-038)', () => {
  const ev = {
    type: 'console.request' as const,
    projectId: null,
    start: new Date(0),
    end: new Date(5),
    status: '200',
    attrs: {},
  };

  it('writes batches with one statement', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const w = new ConsoleEventWriter({ query } as never, silentLog, 10_000, 3);
    w.push(ev);
    w.push(ev);
    w.push(ev); // reaches max → flush
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect((query.mock.calls[0] as unknown as [string, unknown[][]])[1][0]).toHaveLength(3);
  });

  it('a failed write is dropped, not thrown', async () => {
    const w = new ConsoleEventWriter(
      { query: async () => Promise.reject(new Error('db down')) } as never,
      silentLog,
    );
    w.push(ev);
    await expect(w.flush()).resolves.toBeUndefined();
  });
});

describe('project settings (IMP-048, IMP-049)', () => {
  it('defaults: auto-record off, recordings 90 days, token TTL 4h', () => {
    const s = readSettings(undefined);
    expect(s.recording.autoRecord).toBe(false);
    expect(s.retention.recordingsDays).toBe(90);
    expect(s.tokens.maxTtlSeconds).toBe(14_400);
    expect(s.telemetry).toEqual({ enabled: false, pii: 'hashed' });
  });

  it('auto-record needs a storage target', () => {
    expect(projectSettingsSchema.safeParse({ recording: { autoRecord: true } }).success).toBe(
      false,
    );
  });

  it('a corrupt stored document falls back to defaults', () => {
    expect(readSettings({ retention: { recordingsDays: -5 } }).retention.recordingsDays).toBe(90);
  });

  it('diff lists changed paths only, without values', () => {
    const a = readSettings({});
    const b = {
      ...a,
      tokens: { maxTtlSeconds: 600 },
      defaults: { ...a.defaults, theme: 'dark' as const },
    };
    expect(diffKeys(a, b).sort()).toEqual(['defaults.theme', 'tokens.maxTtlSeconds']);
  });
});

describe('SIP number masking (IMP-051)', () => {
  it('keeps the country code and last 4 digits', () => {
    expect(maskNumber('+201001234567')).toBe('+20…4567');
    expect(maskNumber(null)).toBeNull();
  });
});
