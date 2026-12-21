import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateFlowInput,
  FlowCheckpointDto,
  FlowDefinition,
  FlowEnvironment,
  FlowRunDto,
  FlowSummaryDto,
  FlowVersionDto,
  ResumePlan,
} from '@lkc/shared';
import { api, projectPath } from '../../lib/api';

const enc = encodeURIComponent;
const items = <T>(r: { items: T[] }) => r.items;

export const useFlows = (p: string) =>
  useQuery({
    queryKey: ['flows', p],
    queryFn: () => api<{ items: FlowSummaryDto[] }>(projectPath(p, '/flows')).then(items),
  });

export const useFlowVersions = (p: string, slug: string | null) =>
  useQuery({
    queryKey: ['flows', p, 'detail', slug],
    enabled: !!slug,
    queryFn: () =>
      api<{
        flow: { id: string; slug: string; name: string };
        versions: FlowVersionDto[];
        pointers: Record<FlowEnvironment, number | null>;
      }>(projectPath(p, `/flows/${enc(slug!)}`)),
  });

export const useCreateFlow = (p: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (i: CreateFlowInput) =>
      api<FlowSummaryDto>(projectPath(p, '/flows'), { method: 'POST', json: i }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['flows', p] }),
  });
};

export const useSaveFlowDraft = (p: string, slug: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (definition: FlowDefinition) =>
      api<FlowVersionDto>(projectPath(p, `/flows/${enc(slug)}/draft`), {
        method: 'PUT',
        json: { definition },
      }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['flows', p] }),
        qc.invalidateQueries({ queryKey: ['flows', p, 'detail', slug] }),
      ]),
  });
};

export const usePublishFlow = (p: string, slug: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { version: number; environment: FlowEnvironment }) =>
      api<{ version: number; environment: FlowEnvironment }>(
        projectPath(p, `/flows/${enc(slug)}/publish`),
        { method: 'POST', json: v },
      ),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['flows', p] }),
        qc.invalidateQueries({ queryKey: ['flows', p, 'detail', slug] }),
      ]),
  });
};

export const useDeleteFlow = (p: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) =>
      api<void>(projectPath(p, `/flows/${enc(slug)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['flows', p] }),
  });
};

export const useFlowRuns = (p: string, slug: string | null) =>
  useQuery({
    queryKey: ['flows', p, 'runs', slug],
    enabled: !!slug,
    queryFn: () =>
      api<{ items: FlowRunDto[] }>(projectPath(p, `/flows/${enc(slug!)}/runs`)).then(items),
    refetchInterval: 10_000,
  });

export const useFlowRunDetail = (p: string, slug: string | null, runId: string | null) =>
  useQuery({
    queryKey: ['flows', p, 'run', slug, runId],
    enabled: !!slug && !!runId,
    queryFn: () =>
      api<{ run: FlowRunDto; checkpoints: FlowCheckpointDto[]; resume: ResumePlan }>(
        projectPath(p, `/flows/${enc(slug!)}/runs/${enc(runId!)}`),
      ),
  });

export const useResumeFlowRun = (p: string, slug: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { runId: string; force?: boolean }) =>
      api<{ run: FlowRunDto; resume: ResumePlan }>(
        projectPath(p, `/flows/${enc(slug)}/runs/${enc(v.runId)}/resume`),
        { method: 'POST', json: { workerId: 'console-manual-resume', force: v.force ?? true } },
      ),
    onSuccess: (_res, v) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['flows', p, 'runs', slug] }),
        qc.invalidateQueries({ queryKey: ['flows', p, 'run', slug, v.runId] }),
      ]),
  });
};
