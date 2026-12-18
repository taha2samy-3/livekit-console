import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  PERMISSION_MATRIX,
  PROJECT_ROLES,
  permissionsForRoles,
  projectSlugsFromGroups,
  roleHasPermission,
} from './permissions.js';
import { projectSlugSchema } from './schemas.js';

describe('permission matrix (doc/02 §3)', () => {
  it('covers every permission', () => {
    expect(Object.keys(PERMISSION_MATRIX).sort()).toEqual([...PERMISSIONS].sort());
  });

  it('viewer is read-only', () => {
    const p = permissionsForRoles(['viewer']);
    for (const perm of p) expect(perm.endsWith(':read')).toBe(true);
    expect(p.has('rooms:read')).toBe(true);
    expect(p.has('participants:write')).toBe(false);
    expect(p.has('recordings:read')).toBe(false);
  });

  it.each([
    ['operator', 'participants:write', true],
    ['operator', 'rooms:write', false],
    ['operator', 'sip:call', false],
    ['developer', 'sip:call', true],
    ['developer', 'audit:read', false],
    ['builder', 'tokens:create', true],
    ['builder', 'participants:write', false],
    ['admin', 'audit:read', true],
    ['admin', 'platform:admin', false],
  ] as const)('%s × %s = %s', (role, perm, expected) => {
    expect(roleHasPermission(role, perm)).toBe(expected);
  });

  it('platform-admin holds every permission', () => {
    expect(permissionsForRoles(['platform-admin']).size).toBe(PERMISSIONS.length);
  });

  it('only platform-admin holds platform:admin', () => {
    for (const r of PROJECT_ROLES) expect(roleHasPermission(r, 'platform:admin')).toBe(false);
  });

  it('roles combine as a union', () => {
    const p = permissionsForRoles(['operator', 'builder']);
    expect(p.has('participants:write')).toBe(true);
    expect(p.has('tokens:create')).toBe(true);
  });
});

describe('projectSlugsFromGroups', () => {
  it('extracts project slugs from full group paths', () => {
    expect(
      projectSlugsFromGroups([
        '/projects/support',
        '/projects/sales/operators',
        '/teams/x',
        '/projects/',
      ]),
    ).toEqual(['sales', 'support']);
  });
});

describe('projectSlugSchema', () => {
  it.each(['support', 'abc', 'a-b-c', 'p1'.padEnd(32, 'x')])('accepts %s', (s) => {
    expect(projectSlugSchema.safeParse(s).success).toBe(true);
  });
  it.each(['ab', 'Support', '-abc', 'abc-', 'a--b', 'x'.repeat(33), 'a_b'])('rejects %s', (s) => {
    expect(projectSlugSchema.safeParse(s).success).toBe(false);
  });
});
