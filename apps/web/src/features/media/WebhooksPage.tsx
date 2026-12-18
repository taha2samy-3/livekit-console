import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Send } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { SideSheet } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime, formatRelative } from '../../lib/format';
import { useSendTestWebhook, useWebhookEvent, useWebhookEvents, useWebhookStatus } from './api';
import { PageHeader, Table, input } from './ui';

/** doc/06 §2.13 Webhooks viewer: what arrived, whether it was processed, and a test event. */
export function WebhooksPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [event, setEvent] = useState('');
  const [room, setRoom] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const status = useWebhookStatus(project);
  const q = useWebhookEvents(project, { event, room, errorsOnly });
  const one = useWebhookEvent(project, open);
  const test = useSendTestWebhook(project);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('webhooks.title')}>
        <Button
          loading={test.isPending}
          onClick={() =>
            test.mutate(undefined, {
              onSuccess: () => toast.success(t('webhooks.testSent')),
              onError: (e) => toast.error(e),
            })
          }
        >
          <Send aria-hidden className="size-4" />
          {t('webhooks.sendTest')}
        </Button>
      </PageHeader>

      {status.data ? (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-3">
            <dt className="text-[12px] text-muted">{t('webhooks.last')}</dt>
            <dd className="text-[18px] font-semibold">
              {status.data.lastReceivedAt
                ? formatRelative(status.data.lastReceivedAt, i18n.language)
                : t('time.never')}
            </dd>
          </div>
          <div className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-3">
            <dt className="text-[12px] text-muted">{t('webhooks.lastHour')}</dt>
            <dd className="text-[18px] font-semibold" dir="ltr">
              {status.data.lastHourCount}
            </dd>
          </div>
          <div className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-3">
            <dt className="text-[12px] text-muted">{t('webhooks.errors')}</dt>
            <dd
              className={`text-[18px] font-semibold ${status.data.lastHourErrors ? 'text-error' : ''}`}
              dir="ltr"
            >
              {status.data.lastHourErrors}
            </dd>
          </div>
        </dl>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('webhooks.event')}
          <input
            className={input}
            dir="ltr"
            defaultValue={event}
            onBlur={(e) => setEvent(e.target.value.trim())}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('webhooks.room')}
          <input
            className={input}
            dir="ltr"
            defaultValue={room}
            onBlur={(e) => setRoom(e.target.value.trim())}
          />
        </label>
        <label className="flex h-9 items-center gap-2">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          {t('webhooks.errorsOnly')}
        </label>
      </div>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('webhooks.emptyTitle')} body={t('webhooks.emptyBody')} />
      ) : (
        <Table
          caption={t('webhooks.title')}
          columns={[
            t('webhooks.col.received'),
            t('webhooks.col.event'),
            t('webhooks.col.room'),
            t('webhooks.col.result'),
            t('common.actions'),
          ]}
          rows={q.data.map((e) => ({
            key: e.id,
            cells: [
              <time key="t" dateTime={e.receivedAt}>
                {formatDateTime(e.receivedAt, i18n.language)}
              </time>,
              <span key="e" className="flex items-center gap-2">
                <bdi dir="ltr" className="font-mono text-[13px]">
                  {e.event}
                </bdi>
                {e.test ? <StatusBadge status="info">{t('webhooks.test')}</StatusBadge> : null}
              </span>,
              e.room ? <bdi dir="ltr">{e.room}</bdi> : t('time.never'),
              e.error ? (
                <span key="r" className="flex flex-col gap-1">
                  <StatusBadge status="error">{t('webhooks.failed')}</StatusBadge>
                  <span className="text-[12px] text-error">{e.error}</span>
                </span>
              ) : e.processedAt ? (
                <StatusBadge status="ok">{t('webhooks.processed')}</StatusBadge>
              ) : (
                <StatusBadge status="warn">{t('webhooks.pending')}</StatusBadge>
              ),
              <Button key="a" size="sm" onClick={() => setOpen(e.id)}>
                {t('webhooks.view')}
              </Button>,
            ],
          }))}
        />
      )}

      <SideSheet
        open={!!open}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t('webhooks.payload')}
      >
        {one.isPending ? (
          <Skeleton rows={6} />
        ) : one.isError ? (
          <ErrorState error={one.error} />
        ) : (
          <pre dir="ltr" className="overflow-x-auto rounded bg-surface-1 p-3 text-[12px]">
            {JSON.stringify(one.data.payload, null, 2)}
          </pre>
        )}
      </SideSheet>
    </div>
  );
}
