import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AlertEventDto,
  AlertRuleDto,
  AlertRuleInput,
  AutomationDto,
  AutomationInput,
  AutomationRunDto,
  ChannelDto,
  ChannelInput,
  FeaturesDto,
  ListViewDto,
  ListViewInput,
  McpPlatformSettings,
  McpStatusDto,
  ProjectMcpDto,
  SavedViewScope,
} from '@lkc/shared';
import { api, projectPath } from '../../lib/api';

const enc = encodeURIComponent;
const items = <T>(r: { items: T[] }) => r.items;

function useInvalidating<I, O>(keys: readonly (readonly unknown[])[], fn: (i: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

// ───── Automations (P3-04) ─────
export const useAutomations = (p: string) =>
  useQuery({
    queryKey: ['automations', p],
    queryFn: () => api<{ items: AutomationDto[] }>(projectPath(p, '/automations')).then(items),
  });
export const useCreateAutomation = (p: string) =>
  useInvalidating([['automations', p]], (i: AutomationInput) =>
    api<AutomationDto>(projectPath(p, '/automations'), { method: 'POST', json: i }),
  );
export const useUpdateAutomation = (p: string) =>
  useInvalidating([['automations', p]], (v: { id: string; input: AutomationInput }) =>
    api<AutomationDto>(projectPath(p, `/automations/${enc(v.id)}`), {
      method: 'PUT',
      json: v.input,
    }),
  );
export const useDeleteAutomation = (p: string) =>
  useInvalidating([['automations', p]], (id: string) =>
    api<void>(projectPath(p, `/automations/${enc(id)}`), { method: 'DELETE' }),
  );
export const useAutomationRuns = (p: string, id: string | null) =>
  useQuery({
    queryKey: ['automations', p, 'runs', id],
    enabled: !!id,
    queryFn: () =>
      api<{ items: AutomationRunDto[] }>(projectPath(p, `/automations/${enc(id!)}/runs`)).then(
        items,
      ),
  });

// ───── Notification channels (P3-05) ─────
export const useChannels = (p: string) =>
  useQuery({
    queryKey: ['channels', p],
    queryFn: () => api<{ items: ChannelDto[] }>(projectPath(p, '/channels')).then(items),
  });
export const useCreateChannel = (p: string) =>
  useInvalidating([['channels', p]], (i: ChannelInput) =>
    api<ChannelDto>(projectPath(p, '/channels'), { method: 'POST', json: i }),
  );
export const useDeleteChannel = (p: string) =>
  useInvalidating([['channels', p]], (id: string) =>
    api<void>(projectPath(p, `/channels/${enc(id)}`), { method: 'DELETE' }),
  );
export const useTestChannel = (p: string) =>
  useMutation({
    mutationFn: (id: string) =>
      api<{ ok: boolean; error?: string }>(projectPath(p, `/channels/${enc(id)}/test`), {
        method: 'POST',
      }),
  });

// ───── In-console alerts (P3-05) ─────
export const useAlerts = (p: string) =>
  useQuery({
    queryKey: ['alerts', p],
    queryFn: () => api<{ items: AlertRuleDto[] }>(projectPath(p, '/alerts')).then(items),
    refetchInterval: 30_000,
  });
export const useCreateAlert = (p: string) =>
  useInvalidating([['alerts', p]], (i: AlertRuleInput) =>
    api<AlertRuleDto>(projectPath(p, '/alerts'), { method: 'POST', json: i }),
  );
export const useUpdateAlert = (p: string) =>
  useInvalidating([['alerts', p]], (v: { id: string; input: AlertRuleInput }) =>
    api<AlertRuleDto>(projectPath(p, `/alerts/${enc(v.id)}`), { method: 'PUT', json: v.input }),
  );
export const useDeleteAlert = (p: string) =>
  useInvalidating(
    [
      ['alerts', p],
      ['alert-events', p],
    ],
    (id: string) => api<void>(projectPath(p, `/alerts/${enc(id)}`), { method: 'DELETE' }),
  );
export const useAlertEvents = (p: string) =>
  useQuery({
    queryKey: ['alert-events', p],
    queryFn: () => api<{ items: AlertEventDto[] }>(projectPath(p, '/alert-events')).then(items),
    refetchInterval: 30_000,
  });

// ───── Saved views for list pages (P3-09) ─────
export const useListViews = (p: string, scope: Exclude<SavedViewScope, 'events'>) =>
  useQuery({
    queryKey: ['list-views', p, scope],
    queryFn: () =>
      api<{ items: ListViewDto[] }>(projectPath(p, `/views/${enc(scope)}`)).then(items),
  });
export const useSaveListView = (p: string, scope: Exclude<SavedViewScope, 'events'>) =>
  useInvalidating([['list-views', p, scope]], (i: ListViewInput) =>
    api<ListViewDto>(projectPath(p, `/views/${enc(scope)}`), { method: 'POST', json: i }),
  );
export const useDeleteListView = (p: string, scope: Exclude<SavedViewScope, 'events'>) =>
  useInvalidating([['list-views', p, scope]], (id: string) =>
    api<void>(projectPath(p, `/views/${enc(scope)}/${enc(id)}`), { method: 'DELETE' }),
  );

// ───── Participant move / forward / RPC (P3-08) ─────
export const useFeatures = () =>
  useQuery({
    queryKey: ['features'],
    queryFn: () => api<FeaturesDto>('/api/v1/features'),
    staleTime: 5 * 60_000,
  });

export const useMoveParticipant = (p: string, room: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { identity: string; destinationRoom: string; mode: 'move' | 'forward' }) =>
      api<void>(projectPath(p, `/rooms/${enc(room)}/participants/${enc(v.identity)}/move`), {
        method: 'POST',
        json: { destinationRoom: v.destinationRoom, mode: v.mode },
      }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['rooms', p] }),
        qc.invalidateQueries({ queryKey: ['participants', p, room] }),
      ]),
  });
};

export const usePerformRpc = (p: string, room: string) =>
  useMutation({
    mutationFn: (v: {
      identity: string;
      method: string;
      payload: string;
      responseTimeoutMs: number;
    }) =>
      api<{ payload: string }>(
        projectPath(p, `/rooms/${enc(room)}/participants/${enc(v.identity)}/rpc`),
        {
          method: 'POST',
          json: {
            method: v.method,
            payload: v.payload,
            responseTimeoutMs: v.responseTimeoutMs,
          },
        },
      ),
  });

// ───── Platform & Project MCP (doc/10 §5) ─────
export const useProjectMcp = (p: string) =>
  useQuery({
    queryKey: ['mcp', p],
    queryFn: () => api<ProjectMcpDto>(projectPath(p, '/mcp')),
  });
export const usePlatformMcp = (enabled: boolean) =>
  useQuery({
    queryKey: ['platform', 'mcp'],
    enabled,
    queryFn: () => api<McpStatusDto>('/api/v1/platform/mcp'),
  });
export const useSavePlatformMcp = () =>
  useInvalidating([['platform', 'mcp']], (s: McpPlatformSettings) =>
    api<McpStatusDto>('/api/v1/platform/mcp', { method: 'PUT', json: s }),
  );
