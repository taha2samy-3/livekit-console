import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateIngressInput,
  CreateTokenInput,
  EgressDto,
  EgressPresetDto,
  EgressPresetInput,
  IngressCreatedDto,
  IngressDto,
  RecordingDto,
  RecordingUrlDto,
  StartEgressInput,
  StorageTargetDto,
  StorageTargetInput,
  StorageTestResult,
  TokenDto,
  WebhookEventDto,
  WebhookStatusDto,
} from '@lkc/shared';
import { api, projectPath } from '../../lib/api';

const enc = encodeURIComponent;
const items = <T>(r: { items: T[] }) => r.items;
/** Egress state changes on webhooks; a short poll keeps the active list honest. */
const POLL_MS = 5_000;

// ───── Storage targets ─────
const storageKey = (p: string) => ['storage', p] as const;

export function useStorageTargets(project: string, enabled = true) {
  return useQuery({
    queryKey: storageKey(project),
    queryFn: () =>
      api<{ items: StorageTargetDto[] }>(projectPath(project, '/storage-targets')).then(items),
    enabled,
  });
}

export function useCreateStorageTarget(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: StorageTargetInput) =>
      api<StorageTargetDto>(projectPath(project, '/storage-targets'), {
        method: 'POST',
        json: input,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: storageKey(project) }),
  });
}

export function useDeleteStorageTarget(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(projectPath(project, `/storage-targets/${enc(id)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: storageKey(project) }),
  });
}

export function useTestStorageTarget(project: string) {
  return useMutation({
    mutationFn: (id: string) =>
      api<StorageTestResult>(projectPath(project, `/storage-targets/${enc(id)}/test`), {
        method: 'POST',
      }),
  });
}

// ───── Egress ─────
const egressKey = (p: string) => ['egress', p] as const;

export function useEgress(project: string, status: 'active' | 'ended') {
  return useQuery({
    queryKey: [...egressKey(project), status],
    queryFn: () =>
      api<{ items: EgressDto[] }>(projectPath(project, `/egress?status=${status}`)).then(items),
    refetchInterval: status === 'active' ? POLL_MS : false,
  });
}

export function useStartEgress(project: string) {
  const qc = useQueryClient();
  return useMutation({
    /** The key is made once per dialog: a double submit or a retry starts one egress (IMP-056). */
    mutationFn: ({ idempotencyKey, ...input }: StartEgressInput & { idempotencyKey?: string }) =>
      api<EgressDto>(projectPath(project, '/egress'), {
        method: 'POST',
        json: input,
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: egressKey(project) }),
  });
}

export function useStopEgress(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ ok: true }>(projectPath(project, `/egress/${enc(id)}/stop`), { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: egressKey(project) }),
  });
}

export function useUpdateLayout(project: string) {
  return useMutation({
    mutationFn: (v: { id: string; layout: string }) =>
      api<{ ok: true }>(projectPath(project, `/egress/${enc(v.id)}/layout`), {
        method: 'PATCH',
        json: { layout: v.layout },
      }),
  });
}

export function useUpdateStream(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; add?: string[]; remove?: string[] }) =>
      api<{ ok: true }>(projectPath(project, `/egress/${enc(v.id)}/stream`), {
        method: 'PATCH',
        json: { add: v.add ?? [], remove: v.remove ?? [] },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: egressKey(project) }),
  });
}

const presetsKey = (p: string) => ['egress-presets', p] as const;

export function usePresets(project: string) {
  return useQuery({
    queryKey: presetsKey(project),
    queryFn: () =>
      api<{ items: EgressPresetDto[] }>(projectPath(project, '/egress-presets')).then(items),
  });
}

export function useCreatePreset(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: EgressPresetInput) =>
      api<EgressPresetDto>(projectPath(project, '/egress-presets'), {
        method: 'POST',
        json: input,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: presetsKey(project) }),
  });
}

export function useDeletePreset(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(projectPath(project, `/egress-presets/${enc(id)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: presetsKey(project) }),
  });
}

// ───── Recordings ─────
const recordingsKey = (p: string) => ['recordings', p] as const;

export function useRecordings(project: string, room: string) {
  return useQuery({
    queryKey: [...recordingsKey(project), room],
    queryFn: () =>
      api<{ items: RecordingDto[] }>(
        projectPath(project, `/recordings?limit=200${room ? `&room=${enc(room)}` : ''}`),
      ).then(items),
  });
}

/** Each call is audited server-side, so links are fetched on demand, never prefetched. */
export function useRecordingUrl(project: string) {
  return useMutation({
    mutationFn: (v: { id: string; purpose: 'play' | 'download' }) =>
      api<RecordingUrlDto>(projectPath(project, `/recordings/${enc(v.id)}/url`), {
        method: 'POST',
        json: { purpose: v.purpose },
      }),
  });
}

export function useLegalHold(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; legalHold: boolean }) =>
      api<RecordingDto>(projectPath(project, `/recordings/${enc(v.id)}`), {
        method: 'PATCH',
        json: { legalHold: v.legalHold },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: recordingsKey(project) }),
  });
}

export function useDeleteRecording(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(projectPath(project, `/recordings/${enc(id)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: recordingsKey(project) }),
  });
}

// ───── Ingress ─────
const ingressKey = (p: string) => ['ingress', p] as const;

export function useIngress(project: string) {
  return useQuery({
    queryKey: ingressKey(project),
    queryFn: () => api<{ items: IngressDto[] }>(projectPath(project, '/ingress')).then(items),
    refetchInterval: POLL_MS,
  });
}

export function useCreateIngress(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateIngressInput) =>
      api<IngressCreatedDto>(projectPath(project, '/ingress'), { method: 'POST', json: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ingressKey(project) }),
  });
}

export function useRotateIngress(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<IngressCreatedDto>(projectPath(project, `/ingress/${enc(id)}/rotate-key`), {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ingressKey(project) }),
  });
}

export function useDeleteIngress(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(projectPath(project, `/ingress/${enc(id)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ingressKey(project) }),
  });
}

// ───── Tokens and Playground ─────
export function useCreateToken(project: string) {
  return useMutation({
    mutationFn: (input: CreateTokenInput) =>
      api<TokenDto>(projectPath(project, '/tokens'), { method: 'POST', json: input }),
  });
}

export function usePlaygroundToken(project: string) {
  return useMutation({
    mutationFn: (v: { room: string; mode: 'observe' | 'hidden' | 'publish' }) =>
      api<TokenDto>(projectPath(project, '/playground/token'), { method: 'POST', json: v }),
  });
}

// ───── Webhooks viewer ─────
const webhooksKey = (p: string) => ['webhooks', p] as const;

export function useWebhookEvents(
  project: string,
  f: { event: string; room: string; errorsOnly: boolean },
) {
  const q = new URLSearchParams({ limit: '100' });
  if (f.event) q.set('event', f.event);
  if (f.room) q.set('room', f.room);
  if (f.errorsOnly) q.set('errorsOnly', 'true');
  return useQuery({
    queryKey: [...webhooksKey(project), f],
    queryFn: () =>
      api<{ items: WebhookEventDto[] }>(projectPath(project, `/webhooks/events?${q}`)).then(items),
    refetchInterval: 10_000,
  });
}

export function useWebhookEvent(project: string, id: string | null) {
  return useQuery({
    queryKey: [...webhooksKey(project), 'one', id],
    queryFn: () =>
      api<WebhookEventDto & { payload: unknown }>(
        projectPath(project, `/webhooks/events/${enc(id!)}`),
      ),
    enabled: !!id,
  });
}

export function useWebhookStatus(project: string) {
  return useQuery({
    queryKey: [...webhooksKey(project), 'status'],
    queryFn: () => api<WebhookStatusDto>(projectPath(project, '/webhooks/status')),
    refetchInterval: 10_000,
  });
}

export function useSendTestWebhook(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<WebhookEventDto>(projectPath(project, '/webhooks/test'), { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: webhooksKey(project) }),
  });
}
