/**
 * Errors thrown by the Service Layer. The HTTP layer (and later MCP) maps them to responses;
 * services never know which transport called them.
 */
export type ErrorKind =
  | 'validation'
  | 'unauthenticated'
  | 'permission-denied'
  | 'not-found'
  | 'conflict'
  | 'livekit-rejected'
  | 'rate-limited'
  | 'livekit-unavailable';

export const STATUS_BY_KIND: Record<ErrorKind, number> = {
  validation: 400,
  unauthenticated: 401,
  'permission-denied': 403,
  'not-found': 404,
  conflict: 409,
  'livekit-rejected': 422,
  'rate-limited': 429,
  'livekit-unavailable': 503,
};

export class ServiceError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
  get status(): number {
    return STATUS_BY_KIND[this.kind];
  }
}

export const notFound = (what = 'Resource') =>
  new ServiceError('not-found', 'Not found', `${what} not found`);
export const denied = (perm: string) =>
  new ServiceError('permission-denied', 'Permission denied', `Requires ${perm}`);
