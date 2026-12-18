import {
  isRole,
  permissionsForRoles,
  projectSlugsFromGroups,
  type Permission,
  type Role,
} from '@lkc/shared';

/** Who is making the request (doc/02 §7). Built by the Auth Layer, passed to every service call. */
export type Actor = {
  sub: string;
  name: string;
  email?: string;
  via: 'web' | 'mcp' | 'service' | 'system';
  clientId: string;
  roles: Role[];
  permissions: Set<Permission>;
  /** Project slugs from Keycloak groups. Platform admins see all projects regardless. */
  projects: string[];
  isPlatformAdmin: boolean;
  ip?: string;
  requestId?: string;
};

/** Claims we read from a Keycloak ID / access token. */
export type KeycloakClaims = {
  sub: string;
  name?: string;
  preferred_username?: string;
  email?: string;
  groups?: unknown;
  resource_access?: Record<string, { roles?: unknown } | undefined>;
  azp?: string;
};

export function rolesFromClaims(claims: KeycloakClaims, roleClientId: string): Role[] {
  const raw = claims.resource_access?.[roleClientId]?.roles;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is Role => typeof r === 'string' && isRole(r));
}

export function actorFromClaims(
  claims: KeycloakClaims,
  opts: { via: Actor['via']; roleClientId: string; ip?: string; requestId?: string },
): Actor {
  const roles = rolesFromClaims(claims, opts.roleClientId);
  const groups = Array.isArray(claims.groups)
    ? claims.groups.filter((g): g is string => typeof g === 'string')
    : [];
  return {
    sub: claims.sub,
    name: claims.name ?? claims.preferred_username ?? claims.sub,
    ...(claims.email ? { email: claims.email } : {}),
    via: opts.via,
    clientId: claims.azp ?? opts.roleClientId,
    roles,
    permissions: permissionsForRoles(roles),
    projects: projectSlugsFromGroups(groups),
    isPlatformAdmin: roles.includes('platform-admin'),
    ...(opts.ip ? { ip: opts.ip } : {}),
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
  };
}

/** The actor used by jobs and the webhook pipeline. */
export function systemActor(job: string): Actor {
  return {
    sub: `system:${job}`,
    name: job,
    via: 'system',
    clientId: 'livekit-console',
    roles: ['platform-admin'],
    permissions: permissionsForRoles(['platform-admin']),
    projects: [],
    isPlatformAdmin: true,
  };
}
