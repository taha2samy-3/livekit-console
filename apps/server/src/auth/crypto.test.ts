import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Sealer, randomId, safeEqual, safeReturnTo } from './crypto.js';

const sealer = new Sealer(randomBytes(32).toString('base64'));

describe('Sealer (AES-256-GCM)', () => {
  it('round-trips', () => {
    expect(sealer.openJson(sealer.sealJson({ a: 1 }, 'sid'), 'sid')).toEqual({ a: 1 });
  });
  it('fails with the wrong AAD (blob moved to another session)', () => {
    expect(() => sealer.openJson(sealer.sealJson({ a: 1 }, 'sid-1'), 'sid-2')).toThrow();
  });
  it('fails when tampered', () => {
    const blob = sealer.seal('hello');
    blob[blob.length - 1]! ^= 1;
    expect(() => sealer.open(blob)).toThrow();
  });
  it('rejects a short key', () => {
    expect(() => new Sealer(randomBytes(16).toString('base64'))).toThrow();
  });
});

describe('randomId / safeEqual', () => {
  it('session ids are 32 bytes base64url', () => {
    expect(Buffer.from(randomId(), 'base64url')).toHaveLength(32);
  });
  it('compares safely', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('safeReturnTo (S4 open redirect)', () => {
  it.each(['/p/support/rooms', '/', '/a?b=c#d'])('allows %s', (v) =>
    expect(safeReturnTo(v)).toBe(v),
  );
  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'evil',
    '',
    '/a\r\nSet-Cookie: x',
    42,
    undefined,
  ])('rejects %s', (v) => expect(safeReturnTo(v)).toBe('/'));
});
