import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import type { WhereIsResult } from '@lkc/shared';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { api, projectPath } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { field } from '../history/SessionsPage';

/** doc/06 §2.4: "where is this person, and what was their day": live first, then today's history. */
export function WhereIsPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const result = useQuery({
    queryKey: ['whereis', project, q],
    enabled: q.length >= 2,
    queryFn: () => api<WhereIsResult>(projectPath(project, `/whereis?q=${encodeURIComponent(q)}`)),
  });

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[24px] font-semibold">{t('whereis.title')}</h1>
      <form
        role="search"
        className="relative max-w-lg"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(input.trim());
        }}
      >
        <Search
          aria-hidden
          className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted"
        />
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label={t('whereis.placeholder')}
          placeholder={t('whereis.placeholder')}
          className={`${field} w-full ps-8`}
          dir="auto"
        />
      </form>

      {q.length < 2 ? (
        <EmptyState title={t('whereis.hintTitle')} body={t('whereis.hintBody')} />
      ) : result.isPending ? (
        <Skeleton />
      ) : result.isError ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <>
          {result.data.truncated ? <p className="text-warn">{t('whereis.truncated')}</p> : null}
          <section
            aria-labelledby="live-h"
            className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
          >
            <h2 id="live-h" className="mb-2 text-[16px] font-semibold">
              {t('whereis.live')}
            </h2>
            {result.data.live.length === 0 ? (
              <p className="text-muted">{t('whereis.notOnline')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {result.data.live.map((p) => (
                  <li key={`${p.room}-${p.identity}`} className="flex flex-wrap items-center gap-3">
                    <StatusBadge status="live">{t('live.live')}</StatusBadge>
                    <bdi dir="ltr" className="font-medium">
                      {p.name || p.identity}
                    </bdi>
                    <Link
                      to="/p/$project/rooms/$room"
                      params={{ project, room: p.room }}
                      className="text-accent underline-offset-4 hover:underline"
                    >
                      <bdi dir="ltr">{p.room}</bdi>
                    </Link>
                    <span className="text-muted">
                      {p.micMuted === null
                        ? t('whereis.noMic')
                        : p.micMuted
                          ? t('whereis.micMuted')
                          : t('whereis.micOn')}
                      {t('common.dot')}
                      {p.cameraOn ? t('whereis.cameraOn') : t('whereis.cameraOff')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section
            aria-labelledby="today-h"
            className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
          >
            <h2 id="today-h" className="mb-2 text-[16px] font-semibold">
              {t('whereis.today')}
            </h2>
            {result.data.today.length === 0 ? (
              <p className="text-muted">{t('whereis.noHistory')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {result.data.today.map((h, i) => (
                  <li key={`${h.sessionId}-${i}`} className="flex flex-wrap gap-x-3">
                    <bdi dir="ltr" className="font-medium">
                      {h.name || h.identity}
                    </bdi>
                    <Link
                      to="/p/$project/sessions/$id"
                      params={{ project, id: h.sessionId }}
                      className="text-accent underline-offset-4 hover:underline"
                    >
                      <bdi dir="ltr">{h.room}</bdi>
                    </Link>
                    <time dateTime={h.joinedAt} className="text-muted" dir="ltr">
                      {formatDateTime(h.joinedAt, i18n.language)}
                    </time>
                    {h.leftAt ? null : <StatusBadge status="live">{t('live.live')}</StatusBadge>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
