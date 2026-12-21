import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  GitBranch,
  History,
  List,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  FLOW_NODE_TYPES,
  validateFlowDefinition,
  type FlowDefinition,
  type FlowEdge,
  type FlowEnvironment,
  type FlowNode,
  type FlowNodeType,
  type FlowRunDto,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, Dialog, SideSheet } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { Field, PageHeader, input } from '../media/ui';
import {
  useCreateFlow,
  useDeleteFlow,
  useFlowRunDetail,
  useFlowRuns,
  useFlows,
  useFlowVersions,
  usePublishFlow,
  useResumeFlowRun,
  useSaveFlowDraft,
} from './api';

/** Lazy-load React Flow + Dagre so the main Console bundle stays small. */
const FlowCanvas = lazy(() => import('./FlowCanvas').then((m) => ({ default: m.FlowCanvas })));

const RUN_BADGE: Record<FlowRunDto['status'], 'live' | 'info' | 'warn' | 'ok' | 'error'> = {
  running: 'live',
  waiting_input: 'info',
  resuming: 'warn',
  completed: 'ok',
  failed: 'error',
};

/**
 * Dual-view AI Flow Builder (doc/15, ADR-009, ADR-018):
 * - Keyboard-editable List/Tree editor (default accessible path, WCAG 2.5.7 / RTL)
 * - Lazy-loaded Top-to-Bottom @xyflow/react + @dagrejs/dagre diagram canvas
 * - Runs & Crash-Recovery drawer overlaying exact node checkpoint state onto the diagram
 */
export function FlowsPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const canWrite = useCan('flows:write');
  const canPublish = useCan('flows:publish');
  const list = useFlows(project);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const activeSlug = selectedSlug ?? list.data?.[0]?.slug ?? null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('flows.title')}>
        {canWrite ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden className="size-4" />
            {t('flows.new')}
          </Button>
        ) : null}
      </PageHeader>

      {list.isPending ? (
        <Skeleton />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState title={t('flows.emptyTitle')} body={t('flows.emptyBody')} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {list.data.map((f) => (
              <Button
                key={f.id}
                size="sm"
                variant={activeSlug === f.slug ? 'primary' : 'secondary'}
                onClick={() => setSelectedSlug(f.slug)}
              >
                <span>{f.name}</span>
                <span className="font-mono text-[11px] opacity-80" dir="ltr">
                  {t('flows.versionTag', { v: f.latestVersion })}
                </span>
              </Button>
            ))}
          </div>

          {activeSlug ? (
            <FlowEditor
              key={activeSlug}
              project={project}
              slug={activeSlug}
              canWrite={canWrite}
              canPublish={canPublish}
              onDeleted={() => setSelectedSlug(null)}
            />
          ) : null}
        </div>
      )}

      {creating ? (
        <NewFlowDialog
          project={project}
          onClose={() => setCreating(false)}
          onCreated={(slug) => {
            setSelectedSlug(slug);
            setCreating(false);
          }}
        />
      ) : null}
    </div>
  );
}

function FlowEditor({
  project,
  slug,
  canWrite,
  canPublish,
  onDeleted,
}: {
  project: string;
  slug: string;
  canWrite: boolean;
  canPublish: boolean;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const detail = useFlowVersions(project, slug);
  const saveDraft = useSaveFlowDraft(project, slug);
  const publish = usePublishFlow(project, slug);
  const remove = useDeleteFlow(project);
  const [view, setView] = useState<'list' | 'diagram'>('list');
  const [draft, setDraft] = useState<FlowDefinition | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const runDetail = useFlowRunDetail(project, slug, activeRunId);

  const latest = detail.data?.versions[0];
  useEffect(() => {
    if (latest) setDraft(latest.definition);
  }, [latest]);

  const issues = useMemo(() => (draft ? validateFlowDefinition(draft) : []), [draft]);

  if (detail.isPending || !draft) return <Skeleton />;
  if (detail.isError)
    return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />;

  const addNode = () => {
    const id = `step_${draft.nodes.length + 1}`;
    const last = draft.nodes[draft.nodes.length - 1];
    const nextNode: FlowNode = { id, type: 'say', label: id, config: {} };
    const nextEdges: FlowEdge[] = last
      ? [...draft.edges, { id: `e-${last.id}-${id}`, source: last.id, target: id }]
      : draft.edges;
    setDraft({ ...draft, nodes: [...draft.nodes, nextNode], edges: nextEdges });
  };

  const moveNode = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= draft.nodes.length) return;
    const nodes = [...draft.nodes];
    const [item] = nodes.splice(idx, 1);
    nodes.splice(target, 0, item!);
    setDraft({ ...draft, nodes });
  };

  const updateNode = (idx: number, patch: Partial<FlowNode>) => {
    setDraft({
      ...draft,
      nodes: draft.nodes.map((n, i) => (i === idx ? { ...n, ...patch } : n)),
    });
  };

  const removeNode = (id: string) => {
    setDraft({
      ...draft,
      nodes: draft.nodes.filter((n) => n.id !== id),
      edges: draft.edges.filter((e) => e.source !== id && e.target !== id),
    });
  };

  const setNextTarget = (source: string, target: string) => {
    const rest = draft.edges.filter((e) => e.source !== source);
    setDraft({
      ...draft,
      edges: target ? [...rest, { id: `e-${source}-${target}`, source, target }] : rest,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-border bg-surface-1 p-3">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{detail.data.flow.name}</span>
          {detail.data.pointers.staging ? (
            <StatusBadge status="info">
              {t('flows.stagingTag', { v: detail.data.pointers.staging })}
            </StatusBadge>
          ) : null}
          {detail.data.pointers.production ? (
            <StatusBadge status="ok">
              {t('flows.prodTag', { v: detail.data.pointers.production })}
            </StatusBadge>
          ) : null}
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <div className="flex rounded-[var(--radius-control)] border border-border p-0.5">
            <Button
              size="sm"
              variant={view === 'list' ? 'primary' : 'ghost'}
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              <List aria-hidden className="size-4" />
              {t('flows.viewList')}
            </Button>
            <Button
              size="sm"
              variant={view === 'diagram' ? 'primary' : 'ghost'}
              aria-pressed={view === 'diagram'}
              onClick={() => setView('diagram')}
            >
              <GitBranch aria-hidden className="size-4" />
              {t('flows.viewDiagram')}
            </Button>
          </div>
          <Button size="sm" onClick={() => setRunsOpen(true)}>
            <History aria-hidden className="size-4" />
            {t('flows.runs')}
          </Button>
          {canWrite ? (
            <Button
              size="sm"
              loading={saveDraft.isPending}
              onClick={() =>
                saveDraft.mutate(draft, {
                  onSuccess: (v) => toast.success(t('flows.draftSaved', { v: v.version })),
                  onError: (e) => toast.error(e),
                })
              }
            >
              <Save aria-hidden className="size-4" />
              {t('flows.saveDraft')}
            </Button>
          ) : null}
          {canPublish && latest ? (
            <Button size="sm" variant="primary" onClick={() => setPublishOpen(true)}>
              <Upload aria-hidden className="size-4" />
              {t('flows.publish')}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('common.delete')}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {activeRunId && runDetail.data ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-border bg-surface-2 px-3 py-2 text-[13px]"
        >
          <StatusBadge status={RUN_BADGE[runDetail.data.run.status]}>
            {t(`flows.runStatus.${runDetail.data.run.status}`)}
          </StatusBadge>
          <span>
            {t('flows.overlayBanner', {
              node: runDetail.data.resume.nextNodeId ?? t('common.none'),
              v: runDetail.data.resume.pinnedVersion,
              attempt: runDetail.data.resume.attempt,
            })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ms-auto"
            onClick={() => setActiveRunId(null)}
          >
            {t('flows.clearOverlay')}
          </Button>
        </div>
      ) : null}

      {issues.length > 0 ? (
        <div
          role="alert"
          className="rounded-[var(--radius-card)] border border-error bg-error-subtle p-3 text-[13px]"
        >
          <p className="mb-1 flex items-center gap-1.5 font-semibold text-error">
            <AlertTriangle aria-hidden className="size-4" />
            {t('flows.validationIssues', { count: issues.length })}
          </p>
          <ul className="list-inside list-disc text-text">
            {issues.map((iss, idx) => (
              <li key={idx}>{iss.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {view === 'diagram' ? (
        <Suspense fallback={<Skeleton />}>
          <FlowCanvas
            definition={draft}
            issues={issues}
            nodeStates={runDetail.data?.resume.nodeStates}
          />
        </Suspense>
      ) : (
        <div className="flex flex-col gap-2">
          {draft.nodes.map((n, idx) => {
            const firstOut = draft.edges.find((e) => e.source === n.id)?.target ?? '';
            const rt = runDetail.data?.resume.nodeStates[n.id];
            const idemp =
              typeof n.config.idempotencyKey === 'string' ? n.config.idempotencyKey : '';
            const variable = typeof n.config.variable === 'string' ? n.config.variable : '';
            return (
              <div
                key={`${n.id}-${idx}`}
                className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 p-3"
              >
                <div className="grid items-end gap-2 sm:grid-cols-[9rem_1fr_1fr_1fr_auto]">
                  <Field label={t('flows.nodeType')}>
                    {(p) => (
                      <select
                        {...p}
                        disabled={!canWrite}
                        className={input}
                        value={n.type}
                        onChange={(e) => updateNode(idx, { type: e.target.value as FlowNodeType })}
                      >
                        {FLOW_NODE_TYPES.map((nt) => (
                          <option key={nt} value={nt}>
                            {nt}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field label={t('flows.nodeLabel')}>
                    {(p) => (
                      <input
                        {...p}
                        disabled={!canWrite}
                        className={input}
                        value={n.label}
                        onChange={(e) => updateNode(idx, { label: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label={t('flows.nodeId')}>
                    {(p) => (
                      <input
                        {...p}
                        dir="ltr"
                        disabled
                        className={`${input} font-mono text-[12px]`}
                        value={n.id}
                      />
                    )}
                  </Field>
                  <Field label={t('flows.nextStep')}>
                    {(p) => (
                      <select
                        {...p}
                        disabled={!canWrite}
                        className={input}
                        value={firstOut}
                        onChange={(e) => setNextTarget(n.id, e.target.value)}
                      >
                        <option value="">{t('common.none')}</option>
                        {draft.nodes
                          .filter((other) => other.id !== n.id)
                          .map((other) => (
                            <option key={other.id} value={other.id}>
                              {t('flows.nodeOption', { label: other.label, id: other.id })}
                            </option>
                          ))}
                      </select>
                    )}
                  </Field>
                  <div className="flex items-center gap-1">
                    {rt && rt !== 'pending' ? (
                      <StatusBadge
                        status={
                          rt === 'done'
                            ? 'ok'
                            : rt === 'failed'
                              ? 'error'
                              : rt === 'resumed'
                                ? 'warn'
                                : 'live'
                        }
                      >
                        {t(`flows.runState.${rt}`)}
                      </StatusBadge>
                    ) : null}
                    {canWrite ? (
                      <>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={t('flows.moveUp')}
                          disabled={idx === 0}
                          onClick={() => moveNode(idx, -1)}
                        >
                          <ArrowUp aria-hidden className="size-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={t('flows.moveDown')}
                          disabled={idx === draft.nodes.length - 1}
                          onClick={() => moveNode(idx, 1)}
                        >
                          <ArrowDown aria-hidden className="size-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={t('common.delete')}
                          onClick={() => removeNode(n.id)}
                        >
                          <Trash2 aria-hidden className="size-4" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
                {n.type === 'collect' ? (
                  <div className="max-w-xs">
                    <Field label={t('flows.variable')}>
                      {(p) => (
                        <input
                          {...p}
                          dir="ltr"
                          disabled={!canWrite}
                          className={`${input} font-mono text-[12px]`}
                          value={variable}
                          onChange={(e) =>
                            updateNode(idx, {
                              config: { ...n.config, variable: e.target.value },
                            })
                          }
                        />
                      )}
                    </Field>
                  </div>
                ) : null}
                {n.type === 'http_tool' || n.type === 'mcp_tool' ? (
                  <div className="max-w-md">
                    <Field label={t('flows.idempotencyKey')} hint={t('flows.idempotencyHint')}>
                      {(p) => (
                        <input
                          {...p}
                          dir="ltr"
                          disabled={!canWrite}
                          className={`${input} font-mono text-[12px]`}
                          value={idemp}
                          onChange={(e) =>
                            updateNode(idx, {
                              config: { ...n.config, idempotencyKey: e.target.value },
                            })
                          }
                        />
                      )}
                    </Field>
                  </div>
                ) : null}
              </div>
            );
          })}
          {canWrite ? (
            <Button size="sm" className="self-start" onClick={addNode}>
              <Plus aria-hidden className="size-4" />
              {t('flows.addNode')}
            </Button>
          ) : null}
        </div>
      )}

      <PublishDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        version={latest?.version ?? 1}
        disabled={issues.length > 0}
        pending={publish.isPending}
        onPublish={(env) => {
          if (!latest) return;
          publish.mutate(
            { version: latest.version, environment: env },
            {
              onSuccess: () => {
                toast.success(t('flows.published', { v: latest.version, env }));
                setPublishOpen(false);
              },
              onError: (e) => toast.error(e),
            },
          );
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('flows.deleteTitle')}
        actions={
          <>
            <Button onClick={() => setDeleteOpen(false)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                remove.mutate(slug, {
                  onSuccess: () => {
                    toast.success(t('flows.deleted'));
                    setDeleteOpen(false);
                    onDeleted();
                  },
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('common.delete')}
            </Button>
          </>
        }
      >
        <p>{t('flows.deleteBody', { name: detail.data.flow.name })}</p>
      </ConfirmDialog>

      <RunsDrawer
        project={project}
        slug={slug}
        open={runsOpen}
        onClose={() => setRunsOpen(false)}
        canWrite={canWrite}
        onSelectRun={(id) => {
          setActiveRunId(id);
          setView('diagram');
          setRunsOpen(false);
        }}
      />
    </div>
  );
}

function NewFlowDialog({
  project,
  onClose,
  onCreated,
}: {
  project: string;
  onClose: () => void;
  onCreated: (slug: string) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateFlow(project);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) return;
    create.mutate(
      { name: name.trim(), slug: slug.trim() },
      {
        onSuccess: (f) => {
          toast.success(t('flows.created'));
          onCreated(f.slug);
        },
        onError: (err) => toast.error(err),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('flows.newTitle')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t('flows.name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('flows.slug')} hint={t('flows.slugHint')}>
          {(p) => (
            <input
              {...p}
              dir="ltr"
              className={`${input} font-mono`}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            type="submit"
            variant="primary"
            loading={create.isPending}
            disabled={!name.trim() || !slug.trim()}
          >
            {t('flows.new')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PublishDialog({
  open,
  onOpenChange,
  version,
  disabled,
  pending,
  onPublish,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  version: number;
  disabled: boolean;
  pending: boolean;
  onPublish: (env: FlowEnvironment) => void;
}) {
  const { t } = useTranslation();
  const [env, setEnv] = useState<FlowEnvironment>('staging');
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('flows.publishTitle', { v: version })}>
      <div className="flex flex-col gap-4">
        <Field label={t('flows.environment')}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={env}
              onChange={(e) => setEnv(e.target.value as FlowEnvironment)}
            >
              <option value="staging">{t('flows.env.staging')}</option>
              <option value="production">{t('flows.env.production')}</option>
            </select>
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={pending}
            disabled={disabled}
            onClick={() => onPublish(env)}
          >
            {t('flows.publish')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function RunsDrawer({
  project,
  slug,
  open,
  onClose,
  canWrite,
  onSelectRun,
}: {
  project: string;
  slug: string;
  open: boolean;
  onClose: () => void;
  canWrite: boolean;
  onSelectRun: (runId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const runs = useFlowRuns(project, open ? slug : null);
  const resume = useResumeFlowRun(project, slug);

  return (
    <SideSheet open={open} onOpenChange={(o) => !o && onClose()} title={t('flows.runsTitle')}>
      {runs.isPending ? (
        <Skeleton />
      ) : runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
      ) : runs.data.length === 0 ? (
        <EmptyState title={t('flows.noRuns')} body={t('flows.noRunsBody')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {runs.data.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface-1 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={RUN_BADGE[r.status]}>
                  {t(`flows.runStatus.${r.status}`)}
                </StatusBadge>
                <span className="font-mono text-[12px] text-muted" dir="ltr">
                  {t('flows.versionTag', { v: r.flowVersion })}
                </span>
                <span className="ms-auto text-[12px] text-muted">
                  {formatDateTime(r.updatedAt, i18n.language)}
                </span>
              </div>
              <p className="font-mono text-[12px] text-muted" dir="ltr">
                {t('flows.runMeta', {
                  node: r.currentNodeId ?? '-',
                  seq: r.seq,
                  attempt: r.attempt,
                })}
              </p>
              {r.lastError ? <p className="text-[12px] text-error">{r.lastError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => onSelectRun(r.id)}>
                  <GitBranch aria-hidden className="size-3.5" />
                  {t('flows.inspectDiagram')}
                </Button>
                {canWrite && r.status !== 'completed' ? (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={resume.isPending}
                    onClick={() =>
                      resume.mutate(
                        { runId: r.id, force: true },
                        {
                          onSuccess: (res) => {
                            toast.success(
                              t('flows.resumedAt', {
                                node: res.resume.nextNodeId ?? '-',
                              }),
                            );
                            onSelectRun(r.id);
                          },
                          onError: (e) => toast.error(e),
                        },
                      )
                    }
                  >
                    <RotateCcw aria-hidden className="size-3.5" />
                    {t('flows.resume')}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SideSheet>
  );
}
