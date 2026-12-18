import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ActiveAgentDto,
  AgentDefinitionDto,
  AgentDefinitionInput,
  AgentDispatchDto,
  CreateDispatchInput,
  DispatchRuleDto,
  DispatchRuleInput,
  ExplorerQuery,
  ExplorerResult,
  ExportStatusDto,
  InboundTrunkInput,
  OutboundCallInput,
  OutboundTrunkInput,
  PlatformTelemetry,
  ProjectSettings,
  ProjectTelemetry,
  SavedViewDto,
  SavedViewInput,
  SipCallDto,
  SipTrunkDto,
  TestCallStep,
  WideEventDto,
} from '@lkc/shared';
import { api, ApiError, getCsrfToken, projectPath } from '../../lib/api';

const enc = encodeURIComponent;
const items = <T>(r: { items: T[] }) => r.items;

function useInvalidating<I, O>(key: readonly unknown[], fn: (i: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
}

// ───── SIP ─────
export const useSipTrunks = (p: string) =>
  useQuery({
    queryKey: ['sip', p, 'trunks'],
    queryFn: () => api<{ items: SipTrunkDto[] }>(projectPath(p, '/sip/trunks')).then(items),
  });
export const useCreateTrunk = (p: string) =>
  useInvalidating(
    ['sip', p, 'trunks'],
    (
      i:
        | { kind: 'inbound'; input: InboundTrunkInput }
        | { kind: 'outbound'; input: OutboundTrunkInput },
    ) =>
      api<SipTrunkDto>(projectPath(p, `/sip/trunks/${i.kind}`), { method: 'POST', json: i.input }),
  );
export const useDeleteTrunk = (p: string) =>
  useInvalidating(['sip', p, 'trunks'], (id: string) =>
    api<void>(projectPath(p, `/sip/trunks/${enc(id)}`), { method: 'DELETE' }),
  );

export const useSipRules = (p: string) =>
  useQuery({
    queryKey: ['sip', p, 'rules'],
    queryFn: () => api<{ items: DispatchRuleDto[] }>(projectPath(p, '/sip/rules')).then(items),
  });
export const useCreateRule = (p: string) =>
  useInvalidating(['sip', p, 'rules'], (i: DispatchRuleInput) =>
    api<DispatchRuleDto>(projectPath(p, '/sip/rules'), { method: 'POST', json: i }),
  );
export const useDeleteRule = (p: string) =>
  useInvalidating(['sip', p, 'rules'], (id: string) =>
    api<void>(projectPath(p, `/sip/rules/${enc(id)}`), { method: 'DELETE' }),
  );

export const useSipCalls = (p: string, state: 'live' | 'ended') =>
  useQuery({
    queryKey: ['sip', p, 'calls', state],
    queryFn: () =>
      api<{ items: SipCallDto[] }>(projectPath(p, `/sip/calls?state=${state}&limit=100`)).then(
        items,
      ),
    refetchInterval: state === 'live' ? 5000 : false,
  });
export const useOutboundCall = (p: string) =>
  useInvalidating(['sip', p, 'calls'], (i: OutboundCallInput) =>
    api<SipCallDto>(projectPath(p, '/sip/calls'), { method: 'POST', json: i }),
  );
export const useTransfer = (p: string) =>
  useMutation({
    mutationFn: (i: { room: string; identity: string; transferTo: string }) =>
      api<{ ok: true }>(projectPath(p, '/sip/transfer'), { method: 'POST', json: i }),
  });

/** Reads the wizard's SSE answer to a POST (EventSource cannot POST). */
export async function runTestCall(
  p: string,
  input: { number: string; waitSeconds: number },
  onStep: (s: TestCallStep) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(projectPath(p, '/sip/test-call'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-CSRF-Token': getCsrfToken(),
    },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null);
    throw new ApiError(
      body?.status ? body : { type: 'about:blank', title: res.statusText, status: res.status },
    );
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (ev === 'step' && data) onStep(JSON.parse(data) as TestCallStep);
      if (ev === 'error' && data) throw new Error((JSON.parse(data) as { detail: string }).detail);
    }
  }
}

// ───── Agents ─────
export const useActiveAgents = (p: string) =>
  useQuery({
    queryKey: ['agents', p, 'active'],
    queryFn: () => api<{ items: ActiveAgentDto[] }>(projectPath(p, '/agents/active')).then(items),
    refetchInterval: 10_000,
  });
export const useDispatches = (p: string) =>
  useQuery({
    queryKey: ['agents', p, 'dispatches'],
    queryFn: () =>
      api<{ items: AgentDispatchDto[] }>(projectPath(p, '/agents/dispatches')).then(items),
  });
export const useCreateDispatch = (p: string) =>
  useInvalidating(['agents', p, 'dispatches'], (i: CreateDispatchInput) =>
    api<AgentDispatchDto>(projectPath(p, '/agents/dispatches'), { method: 'POST', json: i }),
  );
export const useDeleteDispatch = (p: string) =>
  useInvalidating(['agents', p, 'dispatches'], (d: { id: string; room: string }) =>
    api<void>(projectPath(p, `/agents/dispatches/${enc(d.id)}?room=${enc(d.room)}`), {
      method: 'DELETE',
    }),
  );
export const useAgentDefinitions = (p: string) =>
  useQuery({
    queryKey: ['agents', p, 'definitions'],
    queryFn: () =>
      api<{ items: AgentDefinitionDto[] }>(projectPath(p, '/agents/definitions')).then(items),
    refetchInterval: 60_000,
  });
export const useCreateDefinition = (p: string) =>
  useInvalidating(['agents', p, 'definitions'], (i: AgentDefinitionInput) =>
    api<AgentDefinitionDto>(projectPath(p, '/agents/definitions'), { method: 'POST', json: i }),
  );
export const useDeleteDefinition = (p: string) =>
  useInvalidating(['agents', p, 'definitions'], (id: string) =>
    api<void>(projectPath(p, `/agents/definitions/${enc(id)}`), { method: 'DELETE' }),
  );

// ───── Event Log ─────
export const useExplorer = (p: string, q: ExplorerQuery | null) =>
  useQuery({
    queryKey: ['events', p, 'query', q],
    queryFn: () =>
      api<ExplorerResult>(projectPath(p, '/wide-events/query'), { method: 'POST', json: q }),
    enabled: !!q,
  });
/** Follow: polled every 3 s (IMP-039). */
export const useTail = (p: string, f: { room?: string; identity?: string } | null) =>
  useQuery({
    queryKey: ['events', p, 'tail', f],
    queryFn: () => {
      const qs = new URLSearchParams(Object.entries(f ?? {}).filter(([, v]) => v) as string[][]);
      return api<{ items: WideEventDto[] }>(projectPath(p, `/wide-events/tail?${qs}`)).then(items);
    },
    enabled: !!f && !!(f.room || f.identity),
    refetchInterval: 3000,
  });
export const useSavedViews = (p: string) =>
  useQuery({
    queryKey: ['events', p, 'views'],
    queryFn: () => api<{ items: SavedViewDto[] }>(projectPath(p, '/saved-views')).then(items),
  });
export const useSaveView = (p: string) =>
  useInvalidating(['events', p, 'views'], (i: SavedViewInput) =>
    api<SavedViewDto>(projectPath(p, '/saved-views'), { method: 'POST', json: i }),
  );
export const useDeleteView = (p: string) =>
  useInvalidating(['events', p, 'views'], (id: string) =>
    api<void>(projectPath(p, `/saved-views/${enc(id)}`), { method: 'DELETE' }),
  );

/** "Open trace" link template (Platform → Telemetry), or null. */
export const useTraceLink = () =>
  useQuery({
    queryKey: ['trace-link'],
    queryFn: () =>
      api<{ template: string | null }>('/api/v1/telemetry/trace-link').then((r) => r.template),
    staleTime: 5 * 60_000,
  });
export const traceUrl = (template: string | null | undefined, traceId: string | null) =>
  template && traceId ? template.replace('{traceId}', enc(traceId)) : null;

// ───── Settings and telemetry ─────
export const useProjectSettings = (p: string) =>
  useQuery({
    queryKey: ['settings', p],
    queryFn: () => api<ProjectSettings>(projectPath(p, '/settings')),
  });
export const useSaveSettings = (p: string) =>
  useInvalidating(['settings', p], (s: ProjectSettings) =>
    api<ProjectSettings>(projectPath(p, '/settings'), { method: 'PUT', json: s }),
  );
export const useSaveProjectTelemetry = (p: string) =>
  useInvalidating(['settings', p], (t: ProjectTelemetry) =>
    api<ProjectTelemetry>(projectPath(p, '/telemetry'), { method: 'PUT', json: t }),
  );
export const useReexport = (p: string) =>
  useMutation({
    mutationFn: (from: string) =>
      api<{ ok: true }>(projectPath(p, '/telemetry/reexport'), { method: 'POST', json: { from } }),
  });

export const usePlatformTelemetry = () =>
  useQuery({
    queryKey: ['platform', 'telemetry'],
    queryFn: () => api<PlatformTelemetry>('/api/v1/platform/telemetry'),
  });
export const useSavePlatformTelemetry = () =>
  useInvalidating(['platform', 'telemetry'], (t: PlatformTelemetry) =>
    api<PlatformTelemetry>('/api/v1/platform/telemetry', { method: 'PUT', json: t }),
  );
export const useExportStatus = () =>
  useQuery({
    queryKey: ['platform', 'telemetry', 'status'],
    queryFn: () =>
      api<{ items: ExportStatusDto[] }>('/api/v1/platform/telemetry/status').then(items),
    refetchInterval: 30_000,
  });
export const useTestExport = () =>
  useMutation({
    mutationFn: () =>
      api<{ ok: boolean; traceId?: string; error?: string }>('/api/v1/platform/telemetry/test', {
        method: 'POST',
      }),
  });
