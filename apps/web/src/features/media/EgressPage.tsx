import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from '@tanstack/react-router';
import { CircleDot, RotateCcw, Square, Trash2 } from 'lucide-react';
import { EGRESS_TYPES, ENCODING_PRESETS, type EgressDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, Dialog, AlertDialog } from '../../components/ui/Dialog';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge, type Status } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { SavedViewsBar } from '../phase3/SavedViewsBar';
import {
  useCreatePreset,
  useDeletePreset,
  useEgress,
  usePresets,
  useStartEgress,
  useStopEgress,
  useStorageTargets,
  useUpdateLayout,
  useUpdateStream,
} from './api';
import {
  EGRESS_FIELDS,
  applyPreset,
  emptyEgressForm,
  toEgressRequest,
  validateEgress,
  type EgressForm,
} from './egressForm';
import { Field, PageHeader, Table, formatMs, input } from './ui';

export function egressStatus(s: string): Status {
  if (s === 'EGRESS_ACTIVE' || s === 'EGRESS_STARTING') return 'recording';
  if (s === 'EGRESS_COMPLETE') return 'ok';
  if (s === 'EGRESS_ENDING') return 'info';
  return 'error';
}

/** doc/06 §2.6 Egress: active and history, the start wizard, presets. */
export function EgressPage({ project, tab }: { project: string; tab: 'active' | 'ended' }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canWrite = useCan('egress:write');
  const [startOpen, setStartOpen] = useState(false);
  const q = useEgress(project, tab);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('egress.title')}>
        {canWrite ? (
          <Button variant="primary" onClick={() => setStartOpen(true)}>
            <CircleDot aria-hidden className="size-4" />
            {t('egress.start')}
          </Button>
        ) : null}
      </PageHeader>
      <SavedViewsBar
        project={project}
        scope="egress"
        params={{ tab }}
        onApply={(p) =>
          void navigate({
            to: '/p/$project/egress',
            params: { project },
            search: { tab: p.tab === 'ended' ? 'ended' : 'active' },
            replace: true,
          })
        }
      />

      <nav aria-label={t('egress.tabs')} className="flex gap-1 border-b border-border">
        {(['active', 'ended'] as const).map((k) => (
          <Link
            key={k}
            to="/p/$project/egress"
            params={{ project }}
            search={{ tab: k }}
            aria-current={tab === k ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 ${tab === k ? 'border-accent font-medium' : 'border-transparent text-muted'}`}
          >
            {t(`egress.tab.${k}`)}
          </Link>
        ))}
      </nav>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState
          title={t(tab === 'active' ? 'egress.emptyActive' : 'egress.emptyHistory')}
          body={t('egress.emptyBody')}
        />
      ) : (
        <EgressTable
          project={project}
          items={q.data}
          canWrite={canWrite && tab === 'active'}
          canRetry={canWrite && tab === 'ended'}
        />
      )}

      <Presets project={project} canWrite={canWrite} />
      {canWrite ? (
        <StartEgressDialog project={project} open={startOpen} onOpenChange={setStartOpen} />
      ) : null}
    </div>
  );
}

function EgressTable({
  project,
  items,
  canWrite,
  canRetry = false,
}: {
  project: string;
  items: EgressDto[];
  canWrite: boolean;
  /** History: start again with the same type, room and target (stream keys are not kept). */
  canRetry?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [retrying, setRetrying] = useState<EgressDto | null>(null);
  const [stopping, setStopping] = useState<EgressDto | null>(null);
  const [managing, setManaging] = useState<EgressDto | null>(null);
  const stop = useStopEgress(project);
  const toast = useToast();
  return (
    <>
      <Table
        caption={t('egress.title')}
        columns={[
          t('egress.col.id'),
          t('egress.col.type'),
          t('egress.col.room'),
          t('egress.col.status'),
          t('egress.col.started'),
          t('egress.col.duration'),
          t('egress.col.startedBy'),
          t('egress.col.outputs'),
          ...(canWrite || canRetry ? [t('common.actions')] : []),
        ]}
        rows={items.map((e) => ({
          key: e.egressId,
          cells: [
            <IdText key="id" value={e.egressId} label={t('egress.col.id')} />,
            t(`egress.types.${e.type}`, { defaultValue: e.type }),
            e.room ? <bdi dir="ltr">{e.room}</bdi> : t('time.never'),
            <span key="s" className="flex flex-col gap-1">
              <StatusBadge status={egressStatus(e.status)}>
                {t(`egress.status.${e.status}`, { defaultValue: e.status })}
              </StatusBadge>
              {e.error ? <span className="text-[12px] text-error">{e.error}</span> : null}
            </span>,
            e.startedAt ? (
              <time dateTime={e.startedAt} className="text-muted">
                {formatDateTime(e.startedAt, i18n.language)}
              </time>
            ) : null,
            e.startedAt
              ? formatMs(
                  (e.endedAt ? new Date(e.endedAt).getTime() : Date.now()) -
                    new Date(e.startedAt).getTime(),
                )
              : '',
            e.startedBy ? (
              <IdText key="by" value={e.startedBy} label={t('egress.col.startedBy')} />
            ) : (
              <span key="by" className="text-muted">
                {t('egress.outsideConsole')}
              </span>
            ),
            <span key="o" className="flex flex-col gap-0.5 text-[13px]">
              {e.storageTargetId ? <span>{t('egress.recordingOutput')}</span> : null}
              {e.streams.map((s) => (
                <bdi key={s} dir="ltr" className="font-mono text-[12px]">
                  {s}
                </bdi>
              ))}
            </span>,
            ...(canWrite
              ? [
                  <span key="a" className="flex gap-1">
                    <Button size="sm" onClick={() => setManaging(e)}>
                      {t('egress.manage')}
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setStopping(e)}>
                      <Square aria-hidden className="size-3.5" />
                      {t('egress.stop')}
                    </Button>
                  </span>,
                ]
              : canRetry && e.room
                ? [
                    <Button key="r" size="sm" onClick={() => setRetrying(e)}>
                      <RotateCcw aria-hidden className="size-3.5" />
                      {t('egress.retry')}
                    </Button>,
                  ]
                : []),
          ],
        }))}
      />
      {retrying ? (
        <StartEgressDialog
          project={project}
          open
          onOpenChange={(o) => !o && setRetrying(null)}
          initial={{
            type: retrying.type as EgressForm['type'],
            room: retrying.room ?? '',
            storageTargetId: retrying.storageTargetId ?? '',
          }}
        />
      ) : null}
      <ConfirmDialog
        open={!!stopping}
        onOpenChange={(o) => !o && setStopping(null)}
        title={t('egress.stopTitle')}
        actions={
          <>
            <AlertDialog.Cancel asChild>
              <Button>{t('common.cancel')}</Button>
            </AlertDialog.Cancel>
            <Button
              variant="danger"
              loading={stop.isPending}
              onClick={() =>
                stopping &&
                stop.mutate(stopping.egressId, {
                  onSuccess: () => {
                    toast.success(t('egress.stopped'));
                    setStopping(null);
                  },
                  onError: (err) => toast.error(err),
                })
              }
            >
              {t('egress.stop')}
            </Button>
          </>
        }
      >
        <p>{t('egress.stopBody')}</p>
      </ConfirmDialog>
      {managing ? (
        <ManageEgressDialog project={project} egress={managing} onClose={() => setManaging(null)} />
      ) : null}
    </>
  );
}

/** Layout change and stream add/remove on a running egress. Removing needs the full URL. */
function ManageEgressDialog({
  project,
  egress,
  onClose,
}: {
  project: string;
  egress: EgressDto;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const layout = useUpdateLayout(project);
  const stream = useUpdateStream(project);
  const [newLayout, setNewLayout] = useState('');
  const [url, setUrl] = useState('');
  const run = (kind: 'add' | 'remove') =>
    stream.mutate(
      { id: egress.egressId, [kind]: [url.trim()] },
      {
        onSuccess: () => {
          toast.success(t('egress.updated'));
          setUrl('');
        },
        onError: (err) => toast.error(err),
      },
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('egress.manage')}>
      <div className="flex flex-col gap-6">
        {egress.type === 'room_composite' ? (
          <form
            className="flex items-end gap-2"
            onSubmit={(ev) => {
              ev.preventDefault();
              layout.mutate(
                { id: egress.egressId, layout: newLayout.trim() },
                {
                  onSuccess: () => toast.success(t('egress.updated')),
                  onError: (err) => toast.error(err),
                },
              );
            }}
          >
            <div className="flex-1">
              <Field label={t('egress.layout')} hint={t('egress.layoutHint')}>
                {(p) => (
                  <input
                    {...p}
                    className={input}
                    dir="ltr"
                    value={newLayout}
                    onChange={(e) => setNewLayout(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Button type="submit" disabled={!newLayout.trim()} loading={layout.isPending}>
              {t('egress.apply')}
            </Button>
          </form>
        ) : null}
        <div className="flex flex-col gap-2">
          <Field label={t('egress.streamUrl')} hint={t('egress.streamUrlHint')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                placeholder="rtmp://"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            )}
          </Field>
          <span className="flex gap-2">
            <Button disabled={!url.trim()} loading={stream.isPending} onClick={() => run('add')}>
              {t('egress.addStream')}
            </Button>
            <Button disabled={!url.trim()} loading={stream.isPending} onClick={() => run('remove')}>
              {t('egress.removeStream')}
            </Button>
          </span>
        </div>
      </div>
    </Dialog>
  );
}

export function StartEgressDialog({
  project,
  open,
  onOpenChange,
  room = '',
  initial,
}: {
  project: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  room?: string;
  /** "Retry with same settings": type, room and target of an earlier egress. */
  initial?: Partial<EgressForm>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const start = useStartEgress(project);
  const savePreset = useCreatePreset(project);
  const targets = useStorageTargets(project, open);
  const presets = usePresets(project);
  const [f, setF] = useState<EgressForm>(() => ({ ...emptyEgressForm(room), ...initial }));
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [presetName, setPresetName] = useState('');
  const set = (patch: Partial<EgressForm>) => setF((prev) => ({ ...prev, ...patch }));
  const shows = (k: keyof EgressForm) => EGRESS_FIELDS[f.type].includes(k);
  const err = (k: string) => (errors[k] ? t('egress.fieldInvalid') : undefined);
  const noTargets = targets.data?.length === 0;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const e = validateEgress(f);
    setErrors(e);
    if (Object.keys(e).length) return;
    const req = toEgressRequest(f);
    start.mutate(
      { ...req, idempotencyKey: idemKey },
      {
        onSuccess: (r) => {
          setIdemKey(crypto.randomUUID());
          toast.success(t('egress.started', { id: r.egressId }));
          if (presetName.trim())
            savePreset.mutate(
              {
                name: presetName.trim(),
                type: f.type,
                options: req.options ?? {},
                output: req.output.storageTargetId
                  ? { storageTargetId: req.output.storageTargetId }
                  : {},
              },
              { onError: (x) => toast.error(x) },
            );
          setF(emptyEgressForm(room));
          setPresetName('');
          onOpenChange(false);
        },
        onError: (x) => toast.error(x),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('egress.startTitle')}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {Object.keys(errors).length ? (
          <p
            role="alert"
            className="rounded-[var(--radius-control)] bg-error-subtle p-2 text-error"
          >
            {errors['output'] ? t('egress.outputRequired') : t('egress.errorsSummary')}
          </p>
        ) : null}
        {presets.data?.length ? (
          <Field label={t('egress.preset')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={f.presetId}
                onChange={(e) => {
                  const preset = presets.data.find((x) => x.id === e.target.value);
                  setF(preset ? applyPreset(f, preset) : { ...f, presetId: '' });
                }}
              >
                <option value="">{t('egress.noPreset')}</option>
                {presets.data.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
        <Field label={t('egress.type')}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={f.type}
              onChange={(e) => set({ type: e.target.value as EgressForm['type'], presetId: '' })}
            >
              {EGRESS_TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`egress.types.${x}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <p className="text-[12px] text-muted">{t(`egress.typeHelp.${f.type}`)}</p>

        {shows('room') ? (
          <Field label={t('egress.room')} error={err('room')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={f.room}
                onChange={(e) => set({ room: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {shows('url') ? (
          <Field label={t('egress.url')} error={err('url')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                placeholder="https://"
                value={f.url}
                onChange={(e) => set({ url: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {shows('identity') ? (
          <Field label={t('egress.identity')} error={err('identity')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={f.identity}
                onChange={(e) => set({ identity: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {shows('audioTrackId') ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('egress.audioTrack')} error={err('audioTrackId')}>
              {(p) => (
                <input
                  {...p}
                  className={input}
                  dir="ltr"
                  placeholder="TR_"
                  value={f.audioTrackId}
                  onChange={(e) => set({ audioTrackId: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('egress.videoTrack')}>
              {(p) => (
                <input
                  {...p}
                  className={input}
                  dir="ltr"
                  placeholder="TR_"
                  value={f.videoTrackId}
                  onChange={(e) => set({ videoTrackId: e.target.value })}
                />
              )}
            </Field>
          </div>
        ) : null}
        {shows('trackId') ? (
          <Field label={t('egress.track')} error={err('trackId')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                placeholder="TR_"
                value={f.trackId}
                onChange={(e) => set({ trackId: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {shows('layout') ? (
          <Field label={t('egress.layout')} hint={t('egress.layoutHint')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                placeholder="grid"
                value={f.layout}
                onChange={(e) => set({ layout: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {shows('encoding') ? (
          <Field label={t('egress.encoding')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={f.encoding}
                onChange={(e) => set({ encoding: e.target.value as EgressForm['encoding'] })}
              >
                <option value="">{t('egress.encodingDefault')}</option>
                {ENCODING_PRESETS.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
        {shows('audioOnly') ? (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={f.audioOnly}
              onChange={(e) => set({ audioOnly: e.target.checked })}
            />
            {t('egress.audioOnly')}
          </label>
        ) : null}

        <fieldset className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-border p-3">
          <legend className="px-1 font-medium">{t('egress.output')}</legend>
          <Field
            label={t('egress.recordTo')}
            hint={noTargets ? t('egress.noTargetsHint') : undefined}
          >
            {(p) => (
              <select
                {...p}
                className={input}
                value={f.storageTargetId}
                disabled={noTargets}
                onChange={(e) => set({ storageTargetId: e.target.value })}
              >
                <option value="">{t('egress.noRecording')}</option>
                {targets.data?.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {shows('streams') ? (
            <Field label={t('egress.streams')} hint={t('egress.streamsHint')}>
              {(p) => (
                <textarea
                  {...p}
                  rows={2}
                  dir="ltr"
                  className={`${input} h-auto py-2 font-mono text-[13px]`}
                  placeholder="rtmp://"
                  value={f.streams}
                  onChange={(e) => set({ streams: e.target.value })}
                />
              )}
            </Field>
          ) : null}
        </fieldset>

        <Field label={t('egress.saveAsPreset')} hint={t('egress.saveAsPresetHint')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
            />
          )}
        </Field>

        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={start.isPending}>
            {t('egress.start')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Presets({ project, canWrite }: { project: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const q = usePresets(project);
  const del = useDeletePreset(project);
  const toast = useToast();
  if (!q.data?.length) return null;
  return (
    <section aria-labelledby="presets-h" className="flex flex-col gap-2">
      <h2 id="presets-h" className="text-[18px] font-semibold">
        {t('egress.presets')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {q.data.map((p) => (
          <li
            key={p.id}
            className="flex items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-3 py-1"
          >
            <span className="font-medium">{p.name}</span>
            <span className="text-muted text-[12px]">{t(`egress.types.${p.type}`)}</span>
            {canWrite ? (
              <button
                type="button"
                aria-label={t('egress.deletePreset', { name: p.name })}
                className="inline-flex size-6 items-center justify-center rounded text-muted hover:text-error"
                onClick={() => del.mutate(p.id, { onError: (err) => toast.error(err) })}
              >
                <Trash2 aria-hidden className="size-3.5" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
