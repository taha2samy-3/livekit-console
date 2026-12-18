import { createContext, useContext, type ReactNode } from 'react';
import type { MeResponse, Permission, ProjectSummary } from '@lkc/shared';

const MeCtx = createContext<MeResponse | null>(null);

export function MeProvider({ me, children }: { me: MeResponse; children: ReactNode }) {
  return <MeCtx.Provider value={me}>{children}</MeCtx.Provider>;
}

export function useMe(): MeResponse {
  const me = useContext(MeCtx);
  if (!me) throw new Error('useMe outside <MeProvider>');
  return me;
}

/**
 * Hides UI the user can't use (doc/06 §1.2). This is convenience only: the backend enforces
 * every permission (P6).
 */
export function useCan(perm: Permission): boolean {
  return useMe().permissions.includes(perm);
}

export function useProjectSummary(slug: string): ProjectSummary | undefined {
  return useMe().projects.find((p) => p.slug === slug);
}
