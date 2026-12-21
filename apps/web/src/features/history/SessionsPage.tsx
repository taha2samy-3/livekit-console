import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { formatDateTime } from '../../lib/format';
import { SavedViewsBar } from '../phase3/SavedViewsBar';
import { useSessions, type SessionFilters } from './api';

export const field =
  'h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-2';

export function formatSeconds(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

/** doc/06 §2.5 Sessions (History). Filters live in the URL so a link reopens the same view. */
export function SessionsPage({ project, filters }: { project: string; filters: SessionFilters }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const q = useSessions(project, filters);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  const set = (patch: Partial<SessionFilters>) =>
    void navigate({
      to: '/p/$project/sessions',
      params: { project },
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
    });

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[24px] font-semibold">{t('history.title')}</h1>
      <SavedViewsBar
        project={project}
        scope="sessions"
        params={{
          range: filters.range,
          ...(filters.room ? { room: filters.room } : {}),
          ...(filters.identity ? { identity: filters.identity } : {}),
          ...(filters.has ? { has: filters.has } : {}),
        }}
        onApply={(p) =>
          set({
            range: (p.range as SessionFilters['range']) || '7d',
            room: p.room ?? '',
            identity: p.identity ?? '',
            has: (p.has as SessionFilters['has']) || '',
          })
        }
      />

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('history.range')}
          <select
            className={field}
            value={filters.range}
            onChange={(e) => set({ range: e.target.value as SessionFilters['range'] })}
          >
            {(['24h', '7d', '30d', 'all'] as const).map((r) => (
              <option key={r} value={r}>
                {t(`history.ranges.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('history.room')}
          <input
            className={field}
            dir="ltr"
            defaultValue={filters.room}
            onBlur={(e) => set({ room: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && set({ room: e.currentTarget.value.trim() })}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('history.participant')}
          <input
            className={field}
            dir="ltr"
            defaultValue={filters.identity}
            onBlur={(e) => set({ identity: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && set({ identity: e.currentTarget.value.trim() })}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('history.has')}
          <select
            className={field}
            value={filters.has}
            onChange={(e) => set({ has: e.target.value as SessionFilters['has'] })}
          >
            <option value="">{t('history.hasAny')}</option>
            {(['recording', 'sip', 'agent'] as const).map((h) => (
              <option key={h} value={h}>
                {t(`history.flags.${h}`)}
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
        <EmptyState title={t('history.emptyTitle')} body={t('history.emptyBody')} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border bg-surface-1">
            <table className="w-full border-collapse text-start">
              <thead className="bg-surface-1">
                <tr className="border-b border-border text-[12px] text-muted">
                  {(['room', 'started', 'duration', 'peak', 'flags'] as const).map((c) => (
                    <th key={c} scope="col" className="px-3 py-2 text-start font-medium">
                      {t(`history.col.${c}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr
                    key={s.id}
                    className="border-b border-border last:border-b-0 hover:bg-accent-subtle/40"
                  >
                    <td className="px-3 py-2">
                      <Link
                        to="/p/$project/sessions/$id"
                        params={{ project, id: s.id }}
                        className="font-medium text-accent underline-offset-4 hover:underline"
                      >
                        <bdi dir="ltr">{s.room}</bdi>
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-muted">
                      <time dateTime={s.startedAt}>
                        {formatDateTime(s.startedAt, i18n.language)}
                      </time>
                    </td>
                    <td className="px-3 py-2 tabular-nums" dir="ltr">
                      {s.durationSeconds === null
                        ? t('history.ongoing')
                        : formatSeconds(s.durationSeconds)}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{s.peakParticipants}</td>
                    <td className="px-3 py-2">
                      <span className="flex flex-wrap gap-1">
                        {s.hasRecording ? (
                          <StatusBadge status="recording">
                            {t('history.flags.recording')}
                          </StatusBadge>
                        ) : null}
                        {s.hasSip ? (
                          <StatusBadge status="info">{t('history.flags.sip')}</StatusBadge>
                        ) : null}
                        {s.hasAgent ? (
                          <StatusBadge status="info">{t('history.flags.agent')}</StatusBadge>
                        ) : null}
                        {s.aborted > 0 ? (
                          <StatusBadge status="error">
                            {t('history.aborted', { count: s.aborted })}
                          </StatusBadge>
                        ) : null}
                      </span>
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
