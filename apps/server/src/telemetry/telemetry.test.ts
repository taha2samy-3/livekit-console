import { describe, expect, it } from 'vitest';
import { trace } from '@opentelemetry/api';
import { instruments, startTelemetry, traceFields, withSpan } from './index.js';

describe('telemetry without an endpoint', () => {
  it('is a no-op: instruments accept calls and the stop function resolves', async () => {
    const stop = await startTelemetry({ NODE_ENV: 'test' }, '0.0.0', 'api');
    instruments.lkCalls.add(1, { outcome: 'ok' });
    instruments.sseConnections.add(-1);
    await expect(stop()).resolves.toBeUndefined();
  });

  it('withSpan returns the value and re-throws errors unchanged', async () => {
    expect(await withSpan('t', { a: 1 }, async () => 42)).toBe(42);
    const boom = new Error('boom');
    await expect(withSpan('t', {}, async () => Promise.reject(boom))).rejects.toBe(boom);
  });

  it('log fields are empty outside a span', () => {
    expect(trace.getActiveSpan()).toBeUndefined();
    expect(traceFields()).toEqual({});
  });
});
