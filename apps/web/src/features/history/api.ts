import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { SessionDetailDto, SessionDto } from '@lkc/shared';
import { api, projectPath } from '../../lib/api';

export type SessionFilters = {
  range: '24h' | '7d' | '30d' | 'all';
  room: string;
  identity: string;
  has: '' | 'recording' | 'sip' | 'agent';
};

const RANGE_MS = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 } as const;

function query(f: SessionFilters, cursor?: string) {
  const p = new URLSearchParams({ limit: '50' });
  if (f.range !== 'all') p.set('from', new Date(Date.now() - RANGE_MS[f.range]).toISOString());
  if (f.room) p.set('room', f.room);
  if (f.identity) p.set('identity', f.identity);
  if (f.has) p.set('has', f.has);
  if (cursor) p.set('cursor', cursor);
  return p.toString();
}

export function useSessions(project: string, f: SessionFilters) {
  return useInfiniteQuery({
    queryKey: ['sessions', project, f],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SessionDto[]; nextCursor: string | null }>(
        projectPath(project, `/sessions?${query(f, pageParam)}`),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useSession(project: string, id: string) {
  return useQuery({
    queryKey: ['session', project, id],
    queryFn: () =>
      api<SessionDetailDto>(projectPath(project, `/sessions/${encodeURIComponent(id)}`)),
    retry: (n, err) => (err as { status?: number }).status !== 404 && n < 2,
  });
}

export const exportUrl = (project: string, id: string, format: 'csv' | 'json') =>
  projectPath(project, `/sessions/${encodeURIComponent(id)}/export?format=${format}`);
