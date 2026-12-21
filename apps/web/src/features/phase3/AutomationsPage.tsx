import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { History, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  AUTOMATION_EVENTS,
  AUTOMATION_FIELDS,
  AUTOMATION_OPS,
  automationInputSchema,
  type AutomationAction,
  type AutomationCondition,
  type AutomationDto,
  type AutomationInput,
  type AutomationTrigger,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, Dialog, SideSheet } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { usePresets } from '../media/api';
import { Field, PageHeader, Table, input } from '../media/ui';
import {
  useAutomationRuns,
  useAutomations,
  useChannels,
  useCreateAutomation,
  useDeleteAutomation,
  useUpdateAutomation,
} from './api';

type ActionType = AutomationAction['type'];
const ACTION_TYPES: readonly ActionType[] = [
  'start_egress',
  'dispatch_agent',
  'end_room',
  'remove_participant',
  'notify',
];

function emptyAction(type: ActionType): AutomationAction {
  switch (type) {
    case 'start_egress':
      return { type, presetId: '' };
    case 'dispatch_agent':
      return { type, agentName: '' };
    case 'end_room':
      return { type };
    case 'remove_participant':
      return { type };
    case 'notify':
      return { type, channelId: '', message: '' };
  }
}

/** P3-04 Automations: event/schedule triggers, attribute conditions, Service Layer actions. */
export function AutomationsPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const canWrite = useCan('automations:write');
  const toast = useToast();
  const q = useAutomations(project);
  const del = useDeleteAutomation(project);
  const [editing, setEditing] = useState<AutomationDto | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AutomationDto | null>(null);
  const [runsFor, setRunsFor] = useState<AutomationDto | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('automations.title')}>
        {canWrite ? (
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus aria-hidden className="size-4" />
            {t('automations.new')}
          </Button>
        ) : null}
      </PageHeader>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('automations.emptyTitle')} body={t('automations.emptyBody')} />
      ) : (
        <Table
          caption={t('automations.title')}
          columns={[
            t('automations.col.name'),
            t('automations.col.trigger'),
            t('automations.col.actions'),
            t('automations.col.state'),
            t('automations.col.lastRun'),
            t('automations.col.ops'),
          ]}
          rows={q.data.map((a) => ({
            key: a.id,
            cells: [
              <span key="n" className="font-medium">
                {a.name}
              </span>,
              <bdi key="tr" dir="ltr" className="font-mono text-[13px]">
                {a.trigger.type === 'event' ? a.trigger.event : a.trigger.cron}
              </bdi>,
              <span key="ac" className="flex flex-wrap gap-1">
                {a.actions.map((x, idx) => (
                  <StatusBadge key={idx} status="info">
                    {t(`automations.actionTypes.${x.type}`)}
                  </StatusBadge>
                ))}
              </span>,
              <StatusBadge key="st" status={a.enabled ? 'ok' : 'warn'}>
                {a.enabled ? t('automations.enabled') : t('automations.disabled')}
              </StatusBadge>,
              a.lastRunAt ? (
                <span key="lr" className="flex flex-wrap items-center gap-1.5">
                  <time dateTime={a.lastRunAt} className="text-muted">
                    {formatDateTime(a.lastRunAt, i18n.language)}
                  </time>
                  {a.lastStatus ? (
                    <StatusBadge
                      status={
                        a.lastStatus === 'success'
                          ? 'ok'
                          : a.lastStatus === 'error'
                            ? 'error'
                            : 'info'
                      }
                    >
                      {a.lastStatus}
                    </StatusBadge>
                  ) : null}
                </span>
              ) : (
                t('time.never')
              ),
              <div key="op" className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" onClick={() => setRunsFor(a)}>
                  <History aria-hidden className="size-4" />
                  {t('automations.runs')}
                </Button>
                {canWrite ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('automations.edit')}
                      onClick={() => setEditing(a)}
                    >
                      <Pencil aria-hidden className="size-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('common.delete')}
                      onClick={() => setDeleting(a)}
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </Button>
                  </>
                ) : null}
              </div>,
            ],
          }))}
        />
      )}

      {editing ? (
        <AutomationDialog
          project={project}
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('automations.deleteTitle')}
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
                    toast.success(t('automations.deleted'));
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
        <p>{t('automations.deleteBody', { name: deleting?.name ?? '' })}</p>
      </ConfirmDialog>

      <RunsDrawer project={project} automation={runsFor} onClose={() => setRunsFor(null)} />
    </div>
  );
}

function AutomationDialog({
  project,
  initial,
  onClose,
}: {
  project: string;
  initial: AutomationDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateAutomation(project);
  const update = useUpdateAutomation(project);
  const presets = usePresets(project);
  const channels = useChannels(project);

  const [name, setName] = useState(initial?.name ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [trigger, setTrigger] = useState<AutomationTrigger>(
    initial?.trigger ?? { type: 'event', event: 'room_started' },
  );
  const [conditions, setConditions] = useState<AutomationCondition[]>(initial?.conditions ?? []);
  const [actions, setActions] = useState<AutomationAction[]>(
    initial?.actions ?? [{ type: 'dispatch_agent', agentName: '' }],
  );
  const [error, setError] = useState<string | null>(null);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const payload: AutomationInput = {
      name: name.trim(),
      enabled,
      trigger,
      conditions: trigger.type === 'event' ? conditions : [],
      actions: actions.map((a) => {
        if (a.type === 'notify') return a;
        const copy = { ...a };
        if (!copy.room?.trim()) delete copy.room;
        if (copy.type === 'dispatch_agent' && !copy.metadata?.trim()) delete copy.metadata;
        if (copy.type === 'remove_participant' && !copy.identity?.trim()) delete copy.identity;
        return copy;
      }),
    };
    const r = automationInputSchema.safeParse(payload);
    if (!r.success) {
      setError(r.error.issues[0]?.message ?? t('ops.fieldInvalid'));
      return;
    }
    setError(null);
    const done = {
      onSuccess: () => {
        toast.success(t('automations.saved'));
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
      title={initial ? t('automations.editTitle') : t('automations.newTitle')}
    >
      <form
        onSubmit={submit}
        noValidate
        className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto"
      >
        <Field label={t('automations.col.name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {t('automations.enabled')}
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('automations.triggerType')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={trigger.type}
                onChange={(e) =>
                  setTrigger(
                    e.target.value === 'schedule'
                      ? { type: 'schedule', cron: '0 9 * * 1-5' }
                      : { type: 'event', event: 'room_started' },
                  )
                }
              >
                <option value="event">{t('automations.triggerEvent')}</option>
                <option value="schedule">{t('automations.triggerSchedule')}</option>
              </select>
            )}
          </Field>
          {trigger.type === 'event' ? (
            <Field label={t('automations.event')}>
              {(p) => (
                <select
                  {...p}
                  className={input}
                  value={trigger.event}
                  onChange={(e) =>
                    setTrigger({
                      type: 'event',
                      event: e.target.value as (typeof AUTOMATION_EVENTS)[number],
                    })
                  }
                >
                  {AUTOMATION_EVENTS.map((ev) => (
                    <option key={ev} value={ev}>
                      {ev}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : (
            <Field label={t('automations.cron')} hint={t('automations.cronHint')}>
              {(p) => (
                <input
                  {...p}
                  dir="ltr"
                  className={`${input} font-mono`}
                  value={trigger.cron}
                  onChange={(e) => setTrigger({ type: 'schedule', cron: e.target.value })}
                />
              )}
            </Field>
          )}
        </div>

        {trigger.type === 'event' ? (
          <fieldset className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border p-3">
            <legend className="px-1 font-medium">{t('automations.conditions')}</legend>
            {conditions.map((c, idx) => (
              <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_7rem_1fr_auto]">
                <select
                  aria-label={t('automations.field')}
                  className={input}
                  value={c.field}
                  onChange={(e) =>
                    setConditions(
                      conditions.map((x, i) =>
                        i === idx ? { ...x, field: e.target.value as typeof x.field } : x,
                      ),
                    )
                  }
                >
                  {AUTOMATION_FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t('automations.op')}
                  className={input}
                  value={c.op}
                  onChange={(e) =>
                    setConditions(
                      conditions.map((x, i) =>
                        i === idx ? { ...x, op: e.target.value as typeof x.op } : x,
                      ),
                    )
                  }
                >
                  {AUTOMATION_OPS.map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={t('automations.value')}
                  dir="ltr"
                  className={input}
                  value={c.value}
                  disabled={c.op === 'exists'}
                  onChange={(e) =>
                    setConditions(
                      conditions.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)),
                    )
                  }
                />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('common.delete')}
                  onClick={() => setConditions(conditions.filter((_, i) => i !== idx))}
                >
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              className="self-start"
              disabled={conditions.length >= 10}
              onClick={() =>
                setConditions([...conditions, { field: 'room', op: 'glob', value: '' }])
              }
            >
              <Plus aria-hidden className="size-4" />
              {t('automations.addCondition')}
            </Button>
          </fieldset>
        ) : null}

        <fieldset className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-border p-3">
          <legend className="px-1 font-medium">{t('automations.col.actions')}</legend>
          {actions.map((a, idx) => (
            <div
              key={idx}
              className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 p-2.5"
            >
              <div className="flex gap-2">
                <select
                  aria-label={t('automations.actionType')}
                  className={input}
                  value={a.type}
                  onChange={(e) =>
                    setActions(
                      actions.map((x, i) =>
                        i === idx ? emptyAction(e.target.value as ActionType) : x,
                      ),
                    )
                  }
                >
                  {ACTION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`automations.actionTypes.${type}`)}
                    </option>
                  ))}
                </select>
                {actions.length > 1 ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('common.delete')}
                    onClick={() => setActions(actions.filter((_, i) => i !== idx))}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                ) : null}
              </div>

              {a.type === 'start_egress' ? (
                <Field label={t('settings.preset')}>
                  {(p) => (
                    <select
                      {...p}
                      className={input}
                      value={a.presetId}
                      onChange={(e) =>
                        setActions(
                          actions.map((x, i) =>
                            i === idx ? { ...a, presetId: e.target.value } : x,
                          ),
                        )
                      }
                    >
                      <option value="">{t('common.none')}</option>
                      {presets.data?.map((pr) => (
                        <option key={pr.id} value={pr.id}>
                          {pr.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              ) : null}
              {a.type === 'dispatch_agent' ? (
                <Field label={t('automations.agentName')}>
                  {(p) => (
                    <input
                      {...p}
                      dir="ltr"
                      className={input}
                      value={a.agentName}
                      onChange={(e) =>
                        setActions(
                          actions.map((x, i) =>
                            i === idx ? { ...a, agentName: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  )}
                </Field>
              ) : null}
              {a.type === 'remove_participant' ? (
                <Field label={t('participant.identity')}>
                  {(p) => (
                    <input
                      {...p}
                      dir="ltr"
                      className={input}
                      value={a.identity ?? ''}
                      onChange={(e) =>
                        setActions(
                          actions.map((x, i) =>
                            i === idx ? { ...a, identity: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  )}
                </Field>
              ) : null}
              {a.type !== 'notify' ? (
                <Field label={t('automations.roomOptional')}>
                  {(p) => (
                    <input
                      {...p}
                      dir="ltr"
                      className={input}
                      value={a.room ?? ''}
                      onChange={(e) =>
                        setActions(
                          actions.map((x, i) => (i === idx ? { ...a, room: e.target.value } : x)),
                        )
                      }
                    />
                  )}
                </Field>
              ) : (
                <>
                  <Field label={t('alerts.channel')}>
                    {(p) => (
                      <select
                        {...p}
                        className={input}
                        value={a.channelId}
                        onChange={(e) =>
                          setActions(
                            actions.map((x, i) =>
                              i === idx ? { ...a, channelId: e.target.value } : x,
                            ),
                          )
                        }
                      >
                        <option value="">{t('common.none')}</option>
                        {channels.data?.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field label={t('automations.message')}>
                    {(p) => (
                      <input
                        {...p}
                        className={input}
                        value={a.message}
                        onChange={(e) =>
                          setActions(
                            actions.map((x, i) =>
                              i === idx ? { ...a, message: e.target.value } : x,
                            ),
                          )
                        }
                      />
                    )}
                  </Field>
                </>
              )}
            </div>
          ))}
          <Button
            size="sm"
            className="self-start"
            disabled={actions.length >= 5}
            onClick={() => setActions([...actions, emptyAction('notify')])}
          >
            <Plus aria-hidden className="size-4" />
            {t('automations.addAction')}
          </Button>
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

function RunsDrawer({
  project,
  automation,
  onClose,
}: {
  project: string;
  automation: AutomationDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const q = useAutomationRuns(project, automation?.id ?? null);
  return (
    <SideSheet
      open={automation !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('automations.runsTitle', { name: automation?.name ?? '' })}
    >
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('automations.noRuns')} />
      ) : (
        <ul className="flex flex-col gap-2">
          {q.data.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={r.status === 'success' ? 'ok' : r.status === 'error' ? 'error' : 'info'}
                >
                  {r.status}
                </StatusBadge>
                <time dateTime={r.at} className="text-[12px] text-muted">
                  {formatDateTime(r.at, i18n.language)}
                </time>
                <bdi dir="ltr" className="ms-auto font-mono text-[12px] text-muted">
                  {r.trigger}
                </bdi>
              </div>
              {Object.keys(r.detail).length ? (
                <pre dir="ltr" className="overflow-x-auto rounded bg-surface-2 p-2 text-[12px]">
                  {JSON.stringify(r.detail, null, 2)}
                </pre>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </SideSheet>
  );
}
