import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus, Send, Trash2 } from 'lucide-react';
import {
  ALERT_DEFAULTS,
  ALERT_KINDS,
  CHANNEL_TYPES,
  alertRuleInputSchema,
  channelInputSchema,
  type AlertKind,
  type AlertRuleDto,
  type ChannelDto,
  type ChannelInput,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, Dialog } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { Field, PageHeader, Table, input } from '../media/ui';
import { TabBar, splitList } from '../ops/ui';
import {
  useAlertEvents,
  useAlerts,
  useChannels,
  useCreateAlert,
  useCreateChannel,
  useDeleteAlert,
  useDeleteChannel,
  useTestChannel,
  useUpdateAlert,
} from './api';

type Tab = 'rules' | 'history' | 'channels';

/** P3-05 In-console alerts and notification channels (doc/12 §5). */
export function AlertsPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('rules');
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('alerts.title')} />
      <TabBar
        value={tab}
        onChange={setTab}
        label={t('alerts.title')}
        tabs={(['rules', 'history', 'channels'] as const).map((v) => ({
          value: v,
          label: t(`alerts.tabs.${v}`),
        }))}
      >
        {tab === 'rules' ? <RulesTab project={project} /> : null}
        {tab === 'history' ? <HistoryTab project={project} /> : null}
        {tab === 'channels' ? <ChannelsTab project={project} /> : null}
      </TabBar>
    </div>
  );
}

function RulesTab({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const canWrite = useCan('alerts:write');
  const toast = useToast();
  const q = useAlerts(project);
  const del = useDeleteAlert(project);
  const [editing, setEditing] = useState<AlertRuleDto | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AlertRuleDto | null>(null);

  return (
    <div className="flex flex-col gap-3">
      {canWrite ? (
        <Button className="self-end" variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden className="size-4" />
          {t('alerts.newRule')}
        </Button>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('alerts.emptyRules')} body={t('alerts.emptyRulesBody')} />
      ) : (
        <Table
          caption={t('alerts.tabs.rules')}
          columns={[
            t('alerts.col.name'),
            t('alerts.col.kind'),
            t('alerts.col.threshold'),
            t('alerts.col.state'),
            t('alerts.col.lastValue'),
            t('alerts.col.ops'),
          ]}
          rows={q.data.map((r) => ({
            key: r.id,
            cells: [
              <span key="n" className="font-medium">
                {r.name}
              </span>,
              t(`alerts.kinds.${r.kind}`),
              <bdi key="th" dir="ltr" className="tabular-nums">
                {t('alerts.thresholdFmt', {
                  threshold: r.threshold,
                  unit: ALERT_DEFAULTS[r.kind].unit,
                  minutes: r.windowMinutes,
                })}
              </bdi>,
              <StatusBadge
                key="st"
                status={!r.enabled ? 'info' : r.state === 'firing' ? 'error' : 'ok'}
              >
                {!r.enabled ? t('automations.disabled') : t(`alerts.states.${r.state}`)}
              </StatusBadge>,
              <span key="lv" className="tabular-nums">
                {r.lastValue !== null ? r.lastValue : t('time.never')}
                {r.lastEvalAt ? (
                  <span className="ms-2 text-[12px] text-muted">
                    {formatDateTime(r.lastEvalAt, i18n.language)}
                  </span>
                ) : null}
              </span>,
              canWrite ? (
                <div key="op" className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('automations.edit')}
                    onClick={() => setEditing(r)}
                  >
                    <Pencil aria-hidden className="size-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('common.delete')}
                    onClick={() => setDeleting(r)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </div>
              ) : (
                ''
              ),
            ],
          }))}
        />
      )}
      {editing ? (
        <RuleDialog
          project={project}
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('alerts.deleteRuleTitle')}
        actions={
          <>
            <Button onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() => {
                if (!deleting) return;
                del.mutate(deleting.id, {
                  onSuccess: () => {
                    toast.success(t('alerts.deleted'));
                    setDeleting(null);
                  },
                  onError: (e) => toast.error(e),
                });
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      >
        <p>{t('alerts.deleteBody', { name: deleting?.name ?? '' })}</p>
      </ConfirmDialog>
    </div>
  );
}

function RuleDialog({
  project,
  initial,
  onClose,
}: {
  project: string;
  initial: AlertRuleDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const channels = useChannels(project);
  const create = useCreateAlert(project);
  const update = useUpdateAlert(project);
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<AlertKind>(initial?.kind ?? 'webhooks_stalled');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [threshold, setThreshold] = useState(
    String(initial?.threshold ?? ALERT_DEFAULTS.webhooks_stalled.threshold),
  );
  const [windowMinutes, setWindowMinutes] = useState(
    String(initial?.windowMinutes ?? ALERT_DEFAULTS.webhooks_stalled.windowMinutes),
  );
  const [channelIds, setChannelIds] = useState<string[]>(initial?.channelIds ?? []);
  const [error, setError] = useState<string | null>(null);

  const toggleChannel = (id: string, on: boolean) =>
    setChannelIds((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)));

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const r = alertRuleInputSchema.safeParse({
      name: name.trim(),
      kind,
      enabled,
      threshold: Number(threshold),
      windowMinutes: Number(windowMinutes),
      channelIds,
    });
    if (!r.success) {
      setError(r.error.issues[0]?.message ?? t('ops.fieldInvalid'));
      return;
    }
    setError(null);
    const done = {
      onSuccess: () => {
        toast.success(t('settings.saved'));
        onClose();
      },
      onError: (e: unknown) => toast.error(e),
    };
    if (initial) update.mutate({ id: initial.id, input: r.data }, done);
    else create.mutate(r.data, done);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={initial ? t('alerts.editRule') : t('alerts.newRule')}
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label={t('alerts.col.name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('alerts.col.kind')}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={kind}
              onChange={(e) => {
                const k = e.target.value as AlertKind;
                setKind(k);
                setThreshold(String(ALERT_DEFAULTS[k].threshold));
                setWindowMinutes(String(ALERT_DEFAULTS[k].windowMinutes));
              }}
            >
              {ALERT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`alerts.kinds.${k}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('alerts.col.threshold')} hint={ALERT_DEFAULTS[kind].unit}>
            {(p) => (
              <input
                {...p}
                type="number"
                min={0}
                className={input}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('alerts.windowMinutes')}>
            {(p) => (
              <input
                {...p}
                type="number"
                min={1}
                max={1440}
                className={input}
                value={windowMinutes}
                onChange={(e) => setWindowMinutes(e.target.value)}
              />
            )}
          </Field>
        </div>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {t('automations.enabled')}
        </label>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 font-medium">{t('alerts.tabs.channels')}</legend>
          {channels.data?.length ? (
            channels.data.map((ch) => (
              <label key={ch.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={channelIds.includes(ch.id)}
                  onChange={(e) => toggleChannel(ch.id, e.target.checked)}
                />
                {ch.name}
              </label>
            ))
          ) : (
            <p className="text-[13px] text-muted">{t('alerts.noChannels')}</p>
          )}
        </fieldset>
        {error ? (
          <p role="alert" className="text-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={create.isPending || update.isPending}>
            {t('settings.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function HistoryTab({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const q = useAlertEvents(project);
  if (q.isPending) return <Skeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <EmptyState title={t('alerts.emptyHistory')} />;
  return (
    <Table
      caption={t('alerts.tabs.history')}
      columns={[
        t('audit.col.time'),
        t('alerts.col.name'),
        t('alerts.col.state'),
        t('alerts.col.lastValue'),
        t('alerts.message'),
      ]}
      rows={q.data.map((e) => ({
        key: e.id,
        cells: [
          <time key="at" dateTime={e.at} className="text-muted">
            {formatDateTime(e.at, i18n.language)}
          </time>,
          e.ruleName,
          <StatusBadge key="st" status={e.state === 'firing' ? 'error' : 'ok'}>
            {t(`alerts.states.${e.state}`)}
          </StatusBadge>,
          <span key="v" className="tabular-nums">
            {e.value}
          </span>,
          e.message,
        ],
      }))}
    />
  );
}

function ChannelsTab({ project }: { project: string }) {
  const { t } = useTranslation();
  const canWrite = useCan('alerts:write');
  const toast = useToast();
  const q = useChannels(project);
  const del = useDeleteChannel(project);
  const test = useTestChannel(project);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ChannelDto | null>(null);

  return (
    <div className="flex flex-col gap-3">
      {canWrite ? (
        <Button className="self-end" variant="primary" onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-4" />
          {t('alerts.newChannel')}
        </Button>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('alerts.noChannels')} body={t('alerts.noChannelsBody')} />
      ) : (
        <Table
          caption={t('alerts.tabs.channels')}
          columns={[
            t('alerts.col.name'),
            t('alerts.channelType'),
            t('alerts.target'),
            t('alerts.col.ops'),
          ]}
          rows={q.data.map((ch) => ({
            key: ch.id,
            cells: [
              <span key="n" className="font-medium">
                {ch.name}
              </span>,
              t(`alerts.channelTypes.${ch.type}`),
              <bdi key="tg" dir="ltr" className="font-mono text-[13px]">
                {ch.target}
              </bdi>,
              canWrite ? (
                <div key="op" className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={test.isPending}
                    onClick={() =>
                      test.mutate(ch.id, {
                        onSuccess: (r) =>
                          r.ok
                            ? toast.success(t('alerts.testOk'))
                            : toast.error(new Error(r.error)),
                        onError: (e) => toast.error(e),
                      })
                    }
                  >
                    <Send aria-hidden className="size-4" />
                    {t('alerts.test')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('common.delete')}
                    onClick={() => setDeleting(ch)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </div>
              ) : (
                ''
              ),
            ],
          }))}
        />
      )}
      {creating ? <ChannelDialog project={project} onClose={() => setCreating(false)} /> : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('alerts.deleteChannelTitle')}
        actions={
          <>
            <Button onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() => {
                if (!deleting) return;
                del.mutate(deleting.id, {
                  onSuccess: () => {
                    toast.success(t('alerts.deleted'));
                    setDeleting(null);
                  },
                  onError: (e) => toast.error(e),
                });
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      >
        <p>{t('alerts.deleteBody', { name: deleting?.name ?? '' })}</p>
      </ConfirmDialog>
    </div>
  );
}

function ChannelDialog({ project, onClose }: { project: string; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateChannel(project);
  const [type, setType] = useState<(typeof CHANNEL_TYPES)[number]>('webhook');
  const [name, setName] = useState('');
  const [urlRef, setUrlRef] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const raw: ChannelInput =
      type === 'email'
        ? { type, name: name.trim(), to: splitList(to) }
        : { type, name: name.trim(), urlRef: urlRef.trim() };
    const r = channelInputSchema.safeParse(raw);
    if (!r.success) {
      setError(r.error.issues[0]?.message ?? t('ops.fieldInvalid'));
      return;
    }
    setError(null);
    create.mutate(r.data, {
      onSuccess: () => {
        toast.success(t('settings.saved'));
        onClose();
      },
      onError: (e) => toast.error(e),
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('alerts.newChannel')}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label={t('alerts.channelType')}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={type}
              onChange={(e) => setType(e.target.value as typeof type)}
            >
              {CHANNEL_TYPES.map((c) => (
                <option key={c} value={c}>
                  {t(`alerts.channelTypes.${c}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('alerts.col.name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        {type === 'email' ? (
          <Field label={t('alerts.recipients')} hint={t('alerts.recipientsHint')}>
            {(p) => (
              <textarea
                {...p}
                dir="ltr"
                rows={3}
                className={`${input} h-auto py-2`}
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            )}
          </Field>
        ) : (
          <Field label={t('alerts.urlRef')} hint={t('alerts.urlRefHint')}>
            {(p) => (
              <input
                {...p}
                dir="ltr"
                className={`${input} font-mono`}
                value={urlRef}
                onChange={(e) => setUrlRef(e.target.value)}
              />
            )}
          </Field>
        )}
        {error ? (
          <p role="alert" className="text-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            {t('settings.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
