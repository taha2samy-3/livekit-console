import { PlatformTelemetrySection } from '../ops/SettingsPage';
import { PlatformMcpSection } from '../phase3/PlatformMcpSection';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import type {
  ConnectionTestResult,
  PlatformConnectionDto,
  PlatformHealthDto,
  PlatformProjectDto,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { Logo } from '../../components/ui/Logo';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { api } from '../../lib/api';
import { formatRelative } from '../../lib/format';
import { useMe } from '../../lib/session';
import { NotFound } from '../shell/SystemPages';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface-1 p-4';

function TestResult({ r }: { r: ConnectionTestResult }) {
  const { t } = useTranslation();
  return (
    <span className="flex flex-wrap gap-1" role="status">
      <StatusBadge status={r.api.ok ? 'ok' : 'error'}>
        {r.api.ok ? t('platform.apiOk', { ms: r.api.latencyMs }) : t('platform.apiFailed')}
      </StatusBadge>
      <StatusBadge
        status={r.prometheus === 'ok' ? 'ok' : r.prometheus === 'unreachable' ? 'warn' : 'info'}
      >
        {t(`platform.prometheus.${r.prometheus}`)}
      </StatusBadge>
    </span>
  );
}

function ConnectionRow({ c }: { c: PlatformConnectionDto }) {
  const { t, i18n } = useTranslation();
  const test = useMutation({
    mutationFn: () =>
      api<ConnectionTestResult>(`/api/v1/platform/connections/${c.id}/test`, { method: 'POST' }),
  });
  return (
    <tr className="border-b border-border align-top last:border-b-0">
      <td className="px-3 py-2 font-medium">
        <bdi dir="ltr">{c.name}</bdi>
        <div className="text-[12px] font-normal text-muted" dir="ltr">
          {c.url}
        </div>
      </td>
      <td className="px-3 py-2">{t(`platform.modes.${c.mode}`)}</td>
      <td className="px-3 py-2">
        <StatusBadge status={c.status === 'ok' ? 'ok' : 'warn'}>{c.status}</StatusBadge>
      </td>
      <td className="px-3 py-2 text-muted">
        {c.lastWebhookAt ? formatRelative(c.lastWebhookAt, i18n.language) : t('time.never')}
      </td>
      <td className="px-3 py-2 tabular-nums">{c.projectCount}</td>
      <td className="px-3 py-2">
        <div className="flex flex-col items-start gap-1">
          <Button disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? t('common.loading') : t('platform.test')}
          </Button>
          {test.data ? <TestResult r={test.data} /> : null}
          {test.isError ? <span className="text-error">{t('common.unknownError')}</span> : null}
        </div>
      </td>
    </tr>
  );
}

/** doc/06 §2.13 Platform: connections (with Test connection), projects, system health. */
export function PlatformPage() {
  const { t } = useTranslation();
  const me = useMe();
  const enabled = me.isPlatformAdmin;
  const connections = useQuery({
    queryKey: ['platform', 'connections'],
    enabled,
    queryFn: () => api<{ items: PlatformConnectionDto[] }>('/api/v1/platform/connections'),
  });
  const projects = useQuery({
    queryKey: ['platform', 'projects'],
    enabled,
    queryFn: () => api<{ items: PlatformProjectDto[] }>('/api/v1/platform/projects'),
  });
  const health = useQuery({
    queryKey: ['platform', 'health'],
    enabled,
    queryFn: () => api<PlatformHealthDto>('/api/v1/platform/health'),
    refetchInterval: 30_000,
  });
  if (!enabled) return <NotFound />;

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="flex items-center gap-3 border-b border-border bg-surface-1 px-4 py-3">
        <Logo />
        <span className="font-semibold">{t('app.name')}</span>
        <Link to="/" className="ms-auto inline-flex items-center gap-1 text-accent">
          <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
          {t('platform.back')}
        </Link>
      </header>
      <main id="main" className="mx-auto flex max-w-6xl flex-col gap-4 p-4">
        <h1 className="text-[24px] font-semibold">{t('platform.title')}</h1>

        <section aria-labelledby="sys-h" className={card}>
          <h2 id="sys-h" className="mb-2 text-[16px] font-semibold">
            {t('platform.system')}
          </h2>
          {health.isPending ? (
            <Skeleton rows={1} />
          ) : health.isError ? (
            <ErrorState error={health.error} onRetry={() => void health.refetch()} />
          ) : (
            <div className="flex flex-wrap gap-2">
              <StatusBadge status={health.data.database === 'ok' ? 'ok' : 'error'}>
                {t(`platform.database.${health.data.database}`)}
              </StatusBadge>
              <StatusBadge status={health.data.migrations === 'up-to-date' ? 'ok' : 'warn'}>
                {t(`platform.migrations.${health.data.migrations}`)}
              </StatusBadge>
              <StatusBadge
                status={
                  health.data.deprovisioning.status === 'ok'
                    ? 'ok'
                    : health.data.deprovisioning.status === 'unknown'
                      ? 'warn'
                      : 'error'
                }
              >
                {t(`platform.deprovisioning.${health.data.deprovisioning.status}`)}
              </StatusBadge>
              {health.data.deprovisioning.status !== 'ok' && (
                <p role="alert" className="basis-full text-[14px] text-muted">
                  {t('platform.deprovisioning.hint')}
                </p>
              )}
            </div>
          )}
        </section>

        <section aria-labelledby="conn-h" className={card}>
          <h2 id="conn-h" className="mb-2 text-[16px] font-semibold">
            {t('platform.connections')}
          </h2>
          {connections.isPending ? (
            <Skeleton />
          ) : connections.isError ? (
            <ErrorState error={connections.error} onRetry={() => void connections.refetch()} />
          ) : connections.data.items.length === 0 ? (
            <EmptyState title={t('platform.noConnections')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-start">
                <thead>
                  <tr className="border-b border-border text-[12px] text-muted">
                    {(
                      ['name', 'mode', 'status', 'lastWebhook', 'projects', 'actions'] as const
                    ).map((c) => (
                      <th key={c} scope="col" className="px-3 py-2 text-start font-medium">
                        {t(`platform.col.${c}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {connections.data.items.map((c) => (
                    <ConnectionRow key={c.id} c={c} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="proj-h" className={card}>
          <h2 id="proj-h" className="mb-2 text-[16px] font-semibold">
            {t('platform.projects')}
          </h2>
          {projects.isPending ? (
            <Skeleton />
          ) : projects.isError ? (
            <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
          ) : (
            <table className="w-full border-collapse text-start">
              <thead>
                <tr className="border-b border-border text-[12px] text-muted">
                  {(['slug', 'name', 'prefix', 'connection'] as const).map((c) => (
                    <th key={c} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`platform.col.${c}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {projects.data.items.map((p) => (
                  <tr key={p.slug} className="border-b border-border last:border-b-0">
                    <td className="px-3 py-2 font-medium">
                      <bdi dir="ltr">{p.slug}</bdi>
                    </td>
                    <td className="px-3 py-2">{p.name}</td>
                    <td className="px-3 py-2" dir="ltr">
                      {p.roomPrefix || t('time.never')}
                    </td>
                    <td className="px-3 py-2">
                      <bdi dir="ltr">{p.connection.name}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <PlatformTelemetrySection />
        <PlatformMcpSection enabled={enabled} />
      </main>
    </div>
  );
}
