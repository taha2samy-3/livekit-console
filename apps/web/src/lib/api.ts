import type { MeResponse, Problem } from '@lkc/shared';

export class ApiError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title);
  }
  get status() {
    return this.problem.status;
  }
}

let csrfToken = '';
export const setCsrfToken = (t: string) => {
  csrfToken = t;
};
/** For requests that cannot go through api() (streamed responses). */
export const getCsrfToken = () => csrfToken;

/** Called on 401 so the app can show "session expired" (doc/06 §2.14). */
let onUnauthenticated: () => void = () => {};
export const setUnauthenticatedHandler = (fn: () => void) => {
  onUnauthenticated = fn;
};

export function loginUrl(returnTo = window.location.pathname + window.location.search) {
  return `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/** Same-origin JSON client for the BFF: cookies only, no tokens in the browser (P5). */
export async function api<T>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  if (method !== 'GET' && method !== 'HEAD') headers.set('X-CSRF-Token', csrfToken);
  const res = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    const problem: Problem = body?.status
      ? body
      : {
          type: 'about:blank',
          title: res.statusText,
          status: res.status,
          requestId: res.headers.get('x-request-id') ?? undefined,
        };
    if (res.status === 401) onUnauthenticated();
    throw new ApiError(problem);
  }
  return body as T;
}

export const getMe = () => api<MeResponse>('/api/v1/me');

export async function logout() {
  const { redirectTo } = await api<{ redirectTo: string }>('/auth/logout', { method: 'POST' });
  window.location.assign(redirectTo);
}

export const projectPath = (project: string, rest = '') =>
  `/api/v1/projects/${encodeURIComponent(project)}${rest}`;
