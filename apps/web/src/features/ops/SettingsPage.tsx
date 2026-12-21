import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, Save, Send } from 'lucide-react';
import {
  PII_MODES,
  platformTelemetrySchema,
  projectSettingsSchema,
  type PlatformTelemetry,
  type ProjectSettings,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { usePresets, useStorageTargets } from '../media/api';
import { Field, PageHeader, Table, input } from '../media/ui';
import {
  useExportStatus,
  usePlatformTelemetry,
  useProjectSettings,
  useReexport,
  useSavePlatformTelemetry,
  useSaveProjectTelemetry,
  useSaveSettings,
  useTestExport,
} from './api';
import { Section } from './ui';

/** doc/06 §2.15 Project settings: retention, token TTL, auto-record (off by default), defaults, telemetry. */
export function SettingsPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const q = useProjectSettings(project);
  if (q.isPending) return <Skeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader title={t('settings.title')} />
      <SettingsForm project={project} initial={q.data} />
      <TelemetryForm project={project} initial={q.data.telemetry} />
    </div>
  );
}

function SettingsForm({ project, initial }: { project: string; initial: ProjectSettings }) {
  const { t } = useTranslation();
  const toast = useToast();
  const save = useSaveSettings(project);
  const targets = useStorageTargets(project);
  const presets = usePresets(project);
  const [s, setS] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setS(initial), [initial]);
  const num = (v: string) => (v === '' ? 0 : Number(v));

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const r = projectSettingsSchema.safeParse(s);
    if (!r.success) {
      setError(r.error.issues[0]?.message ?? t('ops.fieldInvalid'));
      return;
    }
    setError(null);
    save.mutate(r.data, {
      onSuccess: () => toast.success(t('settings.saved')),
      onError: (e) => toast.error(e),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Section title={t('settings.retention')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('settings.recordingsDays')}>
            {(p) => (
              <input
                {...p}
                type="number"
                min={1}
                className={input}
                value={s.retention.recordingsDays}
                onChange={(e) =>
                  setS({ ...s, retention: { ...s.retention, recordingsDays: num(e.target.value) } })
                }
              />
            )}
          </Field>
          <Field label={t('settings.wideEventsDays')}>
            {(p) => (
              <input
                {...p}
                type="number"
                min={1}
                max={400}
                className={input}
                value={s.retention.wideEventsDays}
                onChange={(e) =>
                  setS({ ...s, retention: { ...s.retention, wideEventsDays: num(e.target.value) } })
                }
              />
            )}
          </Field>
        </div>
      </Section>
      <Section title={t('settings.tokens')}>
        <Field label={t('settings.maxTtl')} hint={t('settings.maxTtlHint')}>
          {(p) => (
            <input
              {...p}
              type="number"
              min={60}
              className={input}
              value={s.tokens.maxTtlSeconds}
              onChange={(e) => setS({ ...s, tokens: { maxTtlSeconds: num(e.target.value) } })}
            />
          )}
        </Field>
      </Section>
      <Section title={t('settings.recording')}>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={s.recording.autoRecord}
            onChange={(e) =>
              setS({ ...s, recording: { ...s.recording, autoRecord: e.target.checked } })
            }
          />
          {t('settings.autoRecord')}
        </label>
        <p className="text-[13px] text-muted">{t('settings.autoRecordHint')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('settings.target')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={s.recording.storageTargetId ?? ''}
                onChange={(e) => {
                  const { storageTargetId: _, ...rest } = s.recording;
                  setS({
                    ...s,
                    recording: e.target.value ? { ...rest, storageTargetId: e.target.value } : rest,
                  });
                }}
              >
                <option value="">{t('common.none')}</option>
                {targets.data?.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('settings.preset')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={s.recording.presetId ?? ''}
                onChange={(e) => {
                  const { presetId: _, ...rest } = s.recording;
                  setS({
                    ...s,
                    recording: e.target.value ? { ...rest, presetId: e.target.value } : rest,
                  });
                }}
              >
                <option value="">{t('common.none')}</option>
                {presets.data
                  ?.filter((x) => x.type === 'room_composite')
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </select>
            )}
          </Field>
        </div>
      </Section>
      <Section title={t('settings.defaults')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('settings.language')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={s.defaults.language}
                onChange={(e) =>
                  setS({ ...s, defaults: { ...s.defaults, language: e.target.value as '' } })
                }
              >
                <option value="">{t('settings.userChoice')}</option>
                <option value="ar">{t('lang.ar')}</option>
                <option value="en">{t('lang.en')}</option>
              </select>
            )}
          </Field>
          <Field label={t('settings.theme')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={s.defaults.theme}
                onChange={(e) =>
                  setS({ ...s, defaults: { ...s.defaults, theme: e.target.value as '' } })
                }
              >
                <option value="">{t('settings.userChoice')}</option>
                {(['light', 'dark', 'contrast'] as const).map((x) => (
                  <option key={x} value={x}>
                    {t(`theme.${x}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      </Section>
      <Section title={t('settings.mcp.title')}>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={s.mcp.allowed}
            onChange={(e) => setS({ ...s, mcp: { ...s.mcp, allowed: e.target.checked } })}
          />
          {t('settings.mcp.allowed')}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={s.mcp.writeAllowed}
            disabled={!s.mcp.allowed}
            onChange={(e) => setS({ ...s, mcp: { ...s.mcp, writeAllowed: e.target.checked } })}
          />
          {t('settings.mcp.writeAllowed')}
        </label>
        <p className="text-[13px] text-muted">{t('settings.mcp.hint')}</p>
      </Section>
      {error ? (
        <p role="alert" className="text-error">
          {error}
        </p>
      ) : null}
      <Button type="submit" variant="primary" className="self-start" loading={save.isPending}>
        <Save aria-hidden className="size-4" />
        {t('settings.save')}
      </Button>
    </form>
  );
}

function TelemetryForm({
  project,
  initial,
}: {
  project: string;
  initial: ProjectSettings['telemetry'];
}) {
  const { t } = useTranslation();
  const can = useCan('telemetry:settings');
  const toast = useToast();
  const save = useSaveProjectTelemetry(project);
  const reexport = useReexport(project);
  const [v, setV] = useState(initial);
  const [from, setFrom] = useState('');
  useEffect(() => setV(initial), [initial]);
  if (!can) return null;
  return (
    <Section title={t('settings.telemetry')}>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={v.enabled}
          onChange={(e) => setV({ ...v, enabled: e.target.checked })}
        />
        {t('settings.telemetryEnabled')}
      </label>
      <div className="max-w-xs">
        <Field label={t('settings.pii')} hint={t(`settings.piiHint.${v.pii}`)}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={v.pii}
              onChange={(e) => setV({ ...v, pii: e.target.value as typeof v.pii })}
            >
              {PII_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`settings.piiModes.${m}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {v.pii === 'full' ? (
        <p role="note" className="text-[12px] text-warn">
          {t('settings.piiFullWarning')}
        </p>
      ) : null}
      <Button
        className="self-start"
        loading={save.isPending}
        onClick={() =>
          save.mutate(v, {
            onSuccess: () => toast.success(t('settings.saved')),
            onError: (e) => toast.error(e),
          })
        }
      >
        <Save aria-hidden className="size-4" />
        {t('settings.save')}
      </Button>
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="w-60">
            <Field label={t('settings.reexportFrom')} hint={t('settings.reexportHint')}>
              {(p) => (
                <input
                  {...p}
                  type="datetime-local"
                  dir="ltr"
                  className={input}
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              )}
            </Field>
          </div>
          <Button
            className="mt-6"
            disabled={!from}
            loading={reexport.isPending}
            onClick={() =>
              reexport.mutate(new Date(from).toISOString(), {
                onSuccess: () => toast.success(t('settings.reexportQueued')),
                onError: (e) => toast.error(e),
              })
            }
          >
            <RotateCcw aria-hidden className="size-4" />
            {t('settings.reexport')}
          </Button>
        </div>
      </div>
    </Section>
  );
}

/** Platform → Telemetry (doc/12 §3.6): endpoint, headers Secret, signals, trace link, test, status. */
export function PlatformTelemetrySection() {
  const { t, i18n } = useTranslation();
  const q = usePlatformTelemetry();
  const status = useExportStatus();
  const save = useSavePlatformTelemetry();
  const test = useTestExport();
  const toast = useToast();
  const [v, setV] = useState<PlatformTelemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setV(q.data);
  }, [q.data]);
  if (q.isPending || !v) return <Skeleton rows={2} />;
  if (q.isError) return <ErrorState error={q.error} />;
  const sig = (k: keyof PlatformTelemetry['signals']) => (
    <label key={k} className="flex items-center gap-2">
      <input
        type="checkbox"
        className="size-4"
        checked={v.signals[k]}
        onChange={(e) => setV({ ...v, signals: { ...v.signals, [k]: e.target.checked } })}
      />
      {t(`platform.telemetry.signals.${k}`)}
    </label>
  );
  return (
    <Section title={t('platform.telemetry.title')}>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={v.enabled}
          onChange={(e) => setV({ ...v, enabled: e.target.checked })}
        />
        {t('platform.telemetry.enabled')}
      </label>
      <Field label={t('platform.telemetry.endpoint')} hint={t('platform.telemetry.endpointHint')}>
        {(p) => (
          <input
            {...p}
            dir="ltr"
            className={input}
            value={v.endpoint ?? ''}
            onChange={(e) => setV({ ...v, endpoint: e.target.value || undefined })}
          />
        )}
      </Field>
      <Field
        label={t('platform.telemetry.headersRef')}
        hint={t('platform.telemetry.headersRefHint')}
      >
        {(p) => (
          <input
            {...p}
            dir="ltr"
            className={input}
            value={v.headersRef ?? ''}
            onChange={(e) => setV({ ...v, headersRef: e.target.value || undefined })}
          />
        )}
      </Field>
      <Field label={t('platform.telemetry.traceLink')} hint={t('platform.telemetry.traceLinkHint')}>
        {(p) => (
          <input
            {...p}
            dir="ltr"
            className={input}
            value={v.traceLinkTemplate ?? ''}
            onChange={(e) => setV({ ...v, traceLinkTemplate: e.target.value || undefined })}
          />
        )}
      </Field>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1 font-medium">{t('platform.telemetry.signalsLabel')}</legend>
        {(['traces', 'logs', 'metrics', 'audit'] as const).map(sig)}
      </fieldset>
      {error ? (
        <p role="alert" className="text-error">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          variant="primary"
          loading={save.isPending}
          onClick={() => {
            const r = platformTelemetrySchema.safeParse(v);
            if (!r.success) return setError(r.error.issues[0]?.message ?? '');
            setError(null);
            save.mutate(r.data, {
              onSuccess: () => toast.success(t('settings.saved')),
              onError: (e) => toast.error(e),
            });
          }}
        >
          <Save aria-hidden className="size-4" />
          {t('settings.save')}
        </Button>
        <Button
          loading={test.isPending}
          onClick={() =>
            test.mutate(undefined, {
              onSuccess: (r) =>
                r.ok
                  ? toast.success(t('platform.telemetry.testOk', { id: r.traceId ?? '' }))
                  : toast.error(new Error(r.error)),
              onError: (e) => toast.error(e),
            })
          }
        >
          <Send aria-hidden className="size-4" />
          {t('platform.telemetry.test')}
        </Button>
      </div>
      {status.data?.length ? (
        <Table
          caption={t('platform.telemetry.status')}
          columns={[
            t('platform.telemetry.stream'),
            t('platform.telemetry.lastSuccess'),
            t('platform.telemetry.lag'),
            t('platform.telemetry.failures'),
          ]}
          rows={status.data.map((s) => ({
            key: `${s.projectId}/${s.stream}`,
            cells: [
              s.stream,
              s.lastSuccessAt ? formatDateTime(s.lastSuccessAt, i18n.language) : '—',
              s.lagSeconds === null ? '' : t('platform.telemetry.lagValue', { s: s.lagSeconds }),
              s.failures ? (
                <StatusBadge key="f" status="error">
                  {t('platform.telemetry.failuresValue', {
                    n: s.failures,
                    error: s.lastError ?? '',
                  })}
                </StatusBadge>
              ) : (
                <StatusBadge key="f" status="ok">
                  {t('platform.telemetry.healthy')}
                </StatusBadge>
              ),
            ],
          }))}
        />
      ) : null}
    </Section>
  );
}
