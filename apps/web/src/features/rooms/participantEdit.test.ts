import { describe, expect, it } from 'vitest';
import type { ParticipantDto } from '@lkc/shared';
import { buildUpdate, toForm } from './participantEdit';

const p: ParticipantDto = {
  identity: 'alice',
  sid: 'PA_1',
  name: 'Alice',
  kind: 'standard',
  state: 'active',
  joinedAt: null,
  metadata: '',
  attributes: { team: 'ops' },
  permission: { canPublish: true, canSubscribe: true, canPublishData: true },
  isPublisher: true,
  region: '',
  tracks: [],
};

describe('buildUpdate', () => {
  it('returns null when nothing changed', () => {
    expect(buildUpdate(toForm(p), p)).toBeNull();
  });

  it('sends only the changed fields', () => {
    const r = buildUpdate({ ...toForm(p), canPublish: false, name: 'Al' }, p);
    expect(r).toEqual({ input: { name: 'Al', permission: { canPublish: false } } });
  });

  it('sends the whole source list when it changes', () => {
    const r = buildUpdate({ ...toForm(p), sources: ['microphone'] }, p);
    expect(r).toEqual({ input: { permission: { canPublishSources: ['microphone'] } } });
  });

  it('parses attributes, and clearing them sends an empty object', () => {
    expect(buildUpdate({ ...toForm(p), attributes: '{"team":"dev"}' }, p)).toEqual({
      input: { attributes: { team: 'dev' } },
    });
    expect(buildUpdate({ ...toForm(p), attributes: '' }, p)).toEqual({ input: { attributes: {} } });
  });

  it('rejects attributes that are not a JSON object of strings', () => {
    expect(buildUpdate({ ...toForm(p), attributes: '{oops' }, p)).toEqual({
      errors: { attributes: 'invalid' },
    });
    expect(buildUpdate({ ...toForm(p), attributes: '{"n":1}' }, p)).toEqual({
      errors: { attributes: 'notStrings' },
    });
    expect(buildUpdate({ ...toForm(p), attributes: '["a"]' }, p)).toEqual({
      errors: { attributes: 'notStrings' },
    });
  });
});
