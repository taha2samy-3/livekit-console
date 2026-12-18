import { describe, expect, it } from 'vitest';
import {
  fromLiveKitRoom,
  resolveProjectForRoom,
  roomPrefixFor,
  toLiveKitRoom,
} from './roomScope.js';

const support = { slug: 'support', roomPrefix: 'support--' };
const sales = { slug: 'sales', roomPrefix: 'sales--' };
const dflt = { slug: 'default', roomPrefix: '' };

describe('roomScope (R6)', () => {
  it('builds prefixes', () => {
    expect(roomPrefixFor('support', 'shared')).toBe('support--');
    expect(roomPrefixFor('acme', 'dedicated')).toBe('');
    expect(roomPrefixFor('default', 'shared', true)).toBe('');
  });

  it('adds and strips the prefix', () => {
    expect(toLiveKitRoom(support, 'ticket-1')).toBe('support--ticket-1');
    expect(fromLiveKitRoom(support, 'support--ticket-1')).toBe('ticket-1');
  });

  it('rejects rooms of other projects', () => {
    expect(fromLiveKitRoom(support, 'sales--demo')).toBeNull();
    expect(fromLiveKitRoom(support, 'support--')).toBeNull();
    expect(fromLiveKitRoom(support, 'supportx--a')).toBeNull();
  });

  it('a dedicated / default project owns every room', () => {
    expect(fromLiveKitRoom(dflt, 'anything')).toBe('anything');
  });

  it('maps a room to the project with the longest prefix', () => {
    const all = [dflt, support, sales];
    expect(resolveProjectForRoom(all, 'support--t1')?.slug).toBe('support');
    expect(resolveProjectForRoom(all, 'sales--d')?.slug).toBe('sales');
    expect(resolveProjectForRoom(all, 'loose-room')?.slug).toBe('default');
    expect(resolveProjectForRoom([support, sales], 'loose-room')).toBeUndefined();
  });
});
