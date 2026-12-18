import { describe, expect, it } from 'vitest';
import { startEgressSchema, egressPresetInputSchema, webhookEventsQuerySchema } from '@lkc/shared';
import { maskStreamUrl, recordingKey } from './egress.js';
import { clientUrl } from './tokens.js';
import { objectKey } from '../storage/s3.js';

describe('media helpers', () => {
  it('masks the stream key, keeps host and path', () => {
    expect(maskStreamUrl('rtmp://a.example/live/SECRET')).toBe('rtmp://a.example/live/****');
    expect(maskStreamUrl('rtmps://a.example:443/app/sub/KEY')).toBe(
      'rtmps://a.example:443/app/sub/****',
    );
  });

  it('builds sortable recording keys under the prefix', () => {
    const at = new Date('2026-12-18T10:00:00.000Z');
    expect(recordingKey('rec', 'r1', at)).toBe('rec/r1/2026-12-18T10-00-00-000Z.mp4');
    expect(recordingKey('', 'r1', at)).toBe('r1/2026-12-18T10-00-00-000Z.mp4');
    expect(objectKey({ pathPrefix: 'a/b/' }, 'x.mp4')).toBe('a/b/x.mp4');
  });

  it('turns the API URL into a client WebSocket URL', () => {
    expect(clientUrl('http://lk:7880')).toBe('ws://lk:7880');
    expect(clientUrl('https://lk.example')).toBe('wss://lk.example');
    expect(clientUrl('wss://lk.example')).toBe('wss://lk.example');
  });
});

describe('media schemas', () => {
  const target = '00000000-0000-7000-8000-000000000001';

  it('requires the fields of each egress type', () => {
    expect(
      startEgressSchema.safeParse({ type: 'web', output: { storageTargetId: target } }).success,
    ).toBe(false);
    expect(
      startEgressSchema.safeParse({
        type: 'participant',
        room: 'r1',
        output: { storageTargetId: target },
      }).success,
    ).toBe(false);
    expect(
      startEgressSchema.safeParse({
        type: 'room_composite',
        room: 'r1',
        output: { streamUrls: [] },
      }).success,
    ).toBe(false);
    expect(
      startEgressSchema.safeParse({
        type: 'track',
        room: 'r1',
        trackId: 'TR_1',
        output: { storageTargetId: target, streamUrls: ['rtmp://x/live/k'] },
      }).success,
    ).toBe(false);
    expect(
      startEgressSchema.safeParse({
        type: 'room_composite',
        room: 'r1',
        output: { streamUrls: ['rtmp://x/live/k'] },
      }).success,
    ).toBe(true);
  });

  it('never keeps stream URLs (secrets) in a preset', () => {
    const p = egressPresetInputSchema.parse({
      name: 'p',
      type: 'room_composite',
      output: { storageTargetId: target, streamUrls: ['rtmp://x/live/k'] },
    });
    expect(p.output).toEqual({ storageTargetId: target });
  });

  it('reads errorsOnly=false as false', () => {
    expect(webhookEventsQuerySchema.parse({ errorsOnly: 'false' }).errorsOnly).toBe(false);
    expect(webhookEventsQuerySchema.parse({ errorsOnly: 'true' }).errorsOnly).toBe(true);
  });
});
