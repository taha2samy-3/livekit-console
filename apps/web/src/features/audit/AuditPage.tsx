import { useNavigate } from '@tanstack/react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import type { AuditEntryDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { api, projectPath } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { SavedViewsBar } from '../phase3/SavedViewsBar';
import { field } from '../history/SessionsPage';

export type AuditFilters = {
  range: '24h' | '7d' | '30d' | 'all';
  actor: string;
  action: string;
  result: '' | 'success' | 'denied' | 'error';
};
const RANGE_MS = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 } as const;

function params(f: AuditFilters, cursor?: string) {
  const p = new URLSearchParams();
  if (f.range !== 'all') p.set('from', new Date(Date.now() - RANGE_MS[f.range]).toISOString());
  if (f.actor) p.set('actor', f.actor);
  if (f.action) p.set('action', f.action);
  if (f.result) p.set('result', f.result);
  if (cursor) p.set('cursor', cursor);
  return p;
}

const RESULT_STATUS = { success: 'ok', denied: 'warn', error: 'error' } as const;

/** doc/06 §2.12 Audit: who did what, to what, with which result. Export is itself audited. */
export function AuditPage({ project, filters }: { project: string; filters: AuditFilters }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const q = useInfiniteQuery({
    queryKey: ['audit', project, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: AuditEntryDto[]; nextCursor: string | null }>(
        projectPath(project, `/audit?${params(filters, pageParam)}`),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const set = (patch: Partial<AuditFilters>) =>
    void navigate({
      to: '/p/$project/audit',
      params: { project },
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
    });
  const exportHref = (f: 'csv' | 'json') => {
    const p = params(filters);
    p.set('format', f);
    return projectPath(project, `/audit/export?${p}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold">{t('audit.title')}</h1>
        <span className="ms-auto flex gap-2">
          {(['csv', 'json'] as const).map((f) => (
            <a
              key={f}
              href={exportHref(f)}
              download
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-border-strong px-3 hover:bg-accent-subtle"
            >
              <Download aria-hidden className="size-4" />
              {t('history.export', { format: f.toUpperCase() })}
            </a>
          ))}
        </span>
      </div>

      <SavedViewsBar
        project={project}
        scope="audit"
        params={{
          range: filters.range,
          ...(filters.actor ? { actor: filters.actor } : {}),
          ...(filters.action ? { action: filters.action } : {}),
          ...(filters.result ? { result: filters.result } : {}),
        }}
        onApply={(p) =>
          set({
            range: (p.range as AuditFilters['range']) || '7d',
            actor: p.actor ?? '',
            action: p.action ?? '',
            result: (p.result as AuditFilters['result']) || '',
          })
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('history.range')}
          <select
            className={field}
            value={filters.range}
            onChange={(e) => set({ range: e.target.value as AuditFilters['range'] })}
          >
            {(['24h', '7d', '30d', 'all'] as const).map((r) => (
              <option key={r} value={r}>
                {t(`history.ranges.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('audit.actor')}
          <input
            className={field}
            dir="ltr"
            defaultValue={filters.actor}
            onBlur={(e) => set({ actor: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && set({ actor: e.currentTarget.value.trim() })}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('audit.action')}
          <input
            className={field}
            dir="ltr"
            defaultValue={filters.action}
            onBlur={(e) => set({ action: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && set({ action: e.currentTarget.value.trim() })}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('audit.result')}
          <select
            className={field}
            value={filters.result}
            onChange={(e) => set({ result: e.target.value as AuditFilters['result'] })}
          >
            <option value="">{t('history.hasAny')}</option>
            {(['success', 'denied', 'error'] as const).map((r) => (
              <option key={r} value={r}>
                {t(`audit.results.${r}`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t('audit.emptyTitle')} body={t('audit.emptyBody')} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border bg-surface-1">
            <table className="w-full border-collapse text-start">
              <thead>
                <tr className="border-b border-border text-[12px] text-muted">
                  {(['time', 'actor', 'action', 'target', 'result', 'ip'] as const).map((c) => (
                    <th key={c} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`audit.col.${c}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} className="border-b border-border align-top last:border-b-0">
                    <td className="px-3 py-2 text-muted">
                      <time dateTime={e.at}>{formatDateTime(e.at, i18n.language)}</time>
                    </td>
                    <td className="px-3 py-2">
                      <bdi dir="ltr">{e.actorName ?? e.actorSub}</bdi>
                      <span className="text-muted">
                        {t('common.dot')}
                        {t(`audit.via.${e.via}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <bdi dir="ltr" className="font-mono text-[13px]">
                        {e.action}
                      </bdi>
                      {e.details ? (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[12px] text-accent">
                            {t('audit.details')}
                          </summary>
                          <pre
                            dir="ltr"
                            className="mt-1 max-w-md overflow-x-auto rounded bg-surface-2 p-2 text-[12px]"
                          >
                            {JSON.stringify(e.details, null, 2)}
                          </pre>
                        </details>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      {e.targetType ? (
                        <bdi dir="ltr">
                          {e.targetType}
                          {t('common.colon')}
                          {e.targetId}
                        </bdi>
                      ) : (
                        t('time.never')
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={RESULT_STATUS[e.result]}>
                        {t(`audit.results.${e.result}`)}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2 text-muted" dir="ltr">
                      {e.ip ?? t('time.never')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {q.hasNextPage ? (
            <Button
              className="self-center"
              disabled={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {t('common.loadMore')}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
