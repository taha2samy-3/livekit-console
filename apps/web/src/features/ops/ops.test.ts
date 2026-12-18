import { describe, expect, it } from 'vitest';
import { matches } from '../shell/CommandPalette';
import { decodeJwt } from '../media/TokensPage';
import { toQuery } from './EventLogPage';
import { csvCell, toCsv } from './export';
import { splitList } from './ui';

describe('command palette matching', () => {
  it('matches every word, case- and diacritic-insensitive, Arabic too', () => {
    expect(matches('Egress · Media', 'med egr')).toBe(true);
    expect(matches('سجل الأحداث', 'الاحداث')).toBe(true);
    expect(matches('Rooms', 'audit')).toBe(false);
  });
});

describe('Explorer draft → query', () => {
  it('turns filters into typed values and the range into a window', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const q = toQuery(
      {
        type: 'participant.session',
        range: '1h',
        filters: [
          { field: 'kind', op: 'in', value: 'sip, agent' },
          { field: 'duration_ms', op: 'gt', value: '1000' },
          { field: 'room', op: 'exists', value: 'ignored' },
        ],
        groupBy: ['kind'],
        agg: 'count',
        aggField: '',
      },
      now,
    );
    expect(q.from).toBe('2026-12-01T11:00:00.000Z');
    expect(q.filters).toEqual([
      { field: 'kind', op: 'in', value: ['sip', 'agent'] },
      { field: 'duration_ms', op: 'gt', value: 1000 },
      { field: 'room', op: 'exists' },
    ]);
    expect(q).not.toHaveProperty('aggField');
  });
});

describe('export', () => {
  it('neutralises formulas in CSV cells', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(toCsv([]).split('\r\n')[0]).toContain('"tsStart"');
  });
});

describe('helpers', () => {
  it('splits lists on commas and newlines', () => {
    expect(splitList('+201, +202\n+203,')).toEqual(['+201', '+202', '+203']);
  });
  it('decodes token claims, and returns null for garbage', () => {
    const payload = btoa(JSON.stringify({ sub: 'u1', video: { room: 'r1' } })).replace(/=+$/, '');
    expect(decodeJwt(`h.${payload}.s`)).toEqual({ sub: 'u1', video: { room: 'r1' } });
    expect(decodeJwt('nope')).toBeNull();
  });
});
