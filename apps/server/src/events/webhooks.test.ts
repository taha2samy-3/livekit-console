import { describe, expect, it } from 'vitest';
import { egressType, epochToDate } from './webhooks.js';

describe('egressType', () => {
  it('maps the request oneof to the stored type', () => {
    expect(egressType('roomComposite')).toBe('room_composite');
    expect(egressType('trackComposite')).toBe('track_composite');
    expect(egressType('web')).toBe('web');
    expect(egressType('participant')).toBe('participant');
    expect(egressType('track')).toBe('track');
    expect(egressType(undefined)).toBe('unknown');
  });
});

describe('epochToDate', () => {
  const t = Date.UTC(2026, 11, 18, 12, 0, 0);
  it('reads seconds, milliseconds, microseconds and nanoseconds alike', () => {
    expect(epochToDate(BigInt(t / 1000))?.getTime()).toBe(t);
    expect(epochToDate(BigInt(t))?.getTime()).toBe(t);
    expect(epochToDate(BigInt(t) * 1000n)?.getTime()).toBe(t);
    expect(epochToDate(BigInt(t) * 1_000_000n)?.getTime()).toBe(t);
  });
  it('treats zero or missing as unknown', () => {
    expect(epochToDate(0n)).toBeNull();
    expect(epochToDate(undefined)).toBeNull();
  });
});
