import { describe, expect, it } from 'vitest';
import { applyPreset, emptyEgressForm, toEgressRequest, validateEgress } from './egressForm';

const target = '00000000-0000-7000-8000-000000000001';

describe('egress wizard → request (doc/20 M1)', () => {
  it('keeps only the fields of the chosen type', () => {
    const f = {
      ...emptyEgressForm('r1'),
      type: 'track' as const,
      trackId: ' TR_1 ',
      layout: 'grid',
      identity: 'u1',
      streams: 'rtmp://x/live/k',
      storageTargetId: target,
    };
    expect(toEgressRequest(f)).toEqual({
      type: 'track',
      room: 'r1',
      trackId: 'TR_1',
      options: {},
      output: { storageTargetId: target, streamUrls: [] },
    });
  });

  it('splits stream URLs per line and sends options', () => {
    const r = toEgressRequest({
      ...emptyEgressForm('r1'),
      layout: 'speaker',
      encoding: 'H264_1080P_30',
      streams: 'rtmp://a/live/1\n\n rtmps://b/app/2 ',
    });
    expect(r.options).toEqual({ layout: 'speaker', encoding: 'H264_1080P_30' });
    expect(r.output.streamUrls).toEqual(['rtmp://a/live/1', 'rtmps://b/app/2']);
  });

  it('flags missing fields with the server schema', () => {
    expect(validateEgress({ ...emptyEgressForm(), type: 'web' })).toHaveProperty('url');
    expect(validateEgress(emptyEgressForm('r1'))).toHaveProperty('output');
    expect(validateEgress({ ...emptyEgressForm('r1'), storageTargetId: target })).toEqual({});
  });

  it('a preset fills type, options and target', () => {
    const f = applyPreset(emptyEgressForm('r1'), {
      id: 'p1',
      name: 'Meeting',
      type: 'participant',
      options: { encoding: 'H264_720P_30' },
      output: { storageTargetId: target },
      createdAt: '',
    });
    expect(f).toMatchObject({
      type: 'participant',
      presetId: 'p1',
      encoding: 'H264_720P_30',
      storageTargetId: target,
      room: 'r1',
    });
  });
});
