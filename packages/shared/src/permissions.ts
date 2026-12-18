/**
 * Single source of truth for roles → permissions (doc/02-auth-keycloak.md §3).
 * The backend enforces these; the frontend only uses them to hide controls.
 * Code always checks a permission, never a role name.
 */

export const ROLES = [
  'viewer',
  'operator',
  'developer',
  'builder',
  'admin',
  'platform-admin',
] as const;
export type Role = (typeof ROLES)[number];

/** Roles that grant rights inside the projects a user belongs to. */
export const PROJECT_ROLES = ['viewer', 'operator', 'developer', 'builder', 'admin'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const PERMISSIONS = [
  'rooms:read',
  'rooms:write',
  'participants:write',
  'egress:read',
  'egress:write',
  'recordings:read',
  'recordings:delete',
  'ingress:read',
  'ingress:write',
  'sip:read',
  'sip:write',
  'sip:call',
  'agents:read',
  'agents:dispatch',
  'tokens:create',
  'webhooks:read',
  'events:read',
  'automations:read',
  'automations:write',
  'alerts:read',
  'alerts:write',
  'telemetry:settings',
  'flows:read',
  'flows:write',
  'flows:publish',
  'audit:read',
  'project:settings',
  'platform:admin',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const V = 'viewer',
  O = 'operator',
  D = 'developer',
  B = 'builder',
  A = 'admin';

/** Permission → project roles that hold it. `platform-admin` holds every permission. */
export const PERMISSION_MATRIX: Readonly<Record<Permission, readonly ProjectRole[]>> = {
  'rooms:read': [V, O, D, B, A],
  'rooms:write': [D, A],
  'participants:write': [O, D, A],
  'egress:read': [V, O, D, B, A],
  'egress:write': [O, D, A],
  'recordings:read': [O, D, A],
  'recordings:delete': [A],
  'ingress:read': [V, O, D, B, A],
  'ingress:write': [D, A],
  'sip:read': [V, O, D, B, A],
  'sip:write': [D, A],
  'sip:call': [D, A],
  'agents:read': [V, O, D, B, A],
  'agents:dispatch': [O, D, B, A],
  'tokens:create': [D, B, A],
  'webhooks:read': [D, A],
  'events:read': [O, D, B, A],
  'automations:read': [O, D, B, A],
  'automations:write': [D, A],
  'alerts:read': [O, D, B, A],
  'alerts:write': [A],
  'telemetry:settings': [A],
  'flows:read': [V, O, D, B, A],
  'flows:write': [D, B, A],
  'flows:publish': [D, B, A],
  'audit:read': [A],
  'project:settings': [A],
  'platform:admin': [],
};

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function permissionsForRoles(roles: readonly Role[]): Set<Permission> {
  if (roles.includes('platform-admin')) return new Set(PERMISSIONS);
  const out = new Set<Permission>();
  for (const perm of PERMISSIONS) {
    if (PERMISSION_MATRIX[perm].some((r) => roles.includes(r))) out.add(perm);
  }
  return out;
}

export function roleHasPermission(role: Role, perm: Permission): boolean {
  return permissionsForRoles([role]).has(perm);
}

/** Keycloak group path prefix for project membership (doc/02 §2.5). */
export const PROJECT_GROUP_PREFIX = '/projects/';

/** `/projects/support` → `support`. Sub-groups (`/projects/support/ops`) also count as membership. */
export function projectSlugsFromGroups(groups: readonly string[]): string[] {
  const slugs = new Set<string>();
  for (const g of groups) {
    if (!g.startsWith(PROJECT_GROUP_PREFIX)) continue;
    const slug = g.slice(PROJECT_GROUP_PREFIX.length).split('/')[0];
    if (slug) slugs.add(slug);
  }
  return [...slugs].sort();
}
