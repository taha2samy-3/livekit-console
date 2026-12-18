import { describe, expect, it } from 'vitest';
import { formatDateTime, formatDuration, formatRelative } from './format';

const now = Date.parse('2026-01-01T12:00:00Z');

describe('format', () => {
  it('formats durations as Latin digits', () => {
    expect(formatDuration('2026-01-01T11:59:55Z', now)).toBe('00:05');
    expect(formatDuration('2026-01-01T10:57:57Z', now)).toBe('1:02:03');
    expect(formatDuration('2026-01-01T12:00:10Z', now)).toBe('00:00');
  });

  it('uses Latin digits in Arabic', () => {
    expect(formatDateTime('2026-01-01T12:00:00Z', 'ar')).not.toMatch(/[٠-٩]/);
    expect(formatRelative('2026-01-01T11:55:00Z', 'ar', now)).not.toMatch(/[٠-٩]/);
  });

  it('picks the relative unit', () => {
    expect(formatRelative('2026-01-01T09:00:00Z', 'en', now)).toBe('3 hours ago');
  });
});
