import { describe, expect, it } from 'vitest';
import { instantQuery } from './client.js';

const reply = (body: unknown, ok = true) =>
  (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe('instantQuery', () => {
  it('reads the first sample', async () => {
    const f = reply({ status: 'success', data: { result: [{ value: [1, '3'] }] } });
    expect(await instantQuery('http://p', 'nodes', f)).toBe(3);
  });
  it('is null without a URL, on errors and on empty results', async () => {
    expect(await instantQuery(null, 'nodes')).toBeNull();
    expect(await instantQuery('http://p', 'nodes', reply({}, false))).toBeNull();
    expect(
      await instantQuery('http://p', 'nodes', reply({ status: 'success', data: { result: [] } })),
    ).toBeNull();
    const boom = (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    expect(await instantQuery('http://p', 'nodes', boom)).toBeNull();
  });
  it('only sends a named query', async () => {
    let seen = '';
    const f = (async (u: URL) => {
      seen = u.searchParams.get('query') ?? '';
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await instantQuery('http://p', 'nodes', f);
    expect(seen).toBe('count(livekit_room_total)');
  });
});
