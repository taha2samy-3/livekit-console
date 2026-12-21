import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Download, ListTree } from 'lucide-react';
import type { ParticipantKind, SessionDetailDto, SessionParticipantDto } from '@lkc/shared';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { exportUrl, useSession } from './api';
import { formatSeconds } from './SessionsPage';

/** Bar style per kind: pattern, not colour alone (doc/06 §2.5). */
const PATTERN: Record<string, string> = {
  standard: 'bg-accent',
  agent:
    'bg-[repeating-linear-gradient(45deg,var(--accent)_0_4px,transparent_4px_8px)] border border-accent',
  sip: 'bg-[radial-gradient(var(--accent)_1.5px,transparent_1.5px)] [background-size:6px_6px] border border-accent',
};
const patternFor = (k: ParticipantKind) => PATTERN[k] ?? 'bg-accent-subtle border border-accent';

function Bars({ s }: { s: SessionDetailDto }) {
  const { t } = useTranslation();
  const start = new Date(s.startedAt).getTime();
  const end = s.endedAt ? new Date(s.endedAt).getTime() : Date.now();
  const span = Math.max(1, end - start);
  const pos = (p: SessionParticipantDto) => {
    const a = Math.max(0, new Date(p.joinedAt).getTime() - start);
    const b = Math.min(span, (p.leftAt ? new Date(p.leftAt).getTime() : end) - start);
    return {
      marginInlineStart: `${(a / span) * 100}%`,
      inlineSize: `${Math.max(1, ((b - a) / span) * 100)}%`,
    };
  };
  return (
    <ul className="flex flex-col gap-2" aria-label={t('history.bars')}>
      {s.participants.map((p) => (
        <li key={p.id} className="grid grid-cols-[10rem_1fr] items-center gap-3">
          <span className="truncate text-[13px]" title={p.identity}>
            <bdi dir="ltr">{p.name ?? p.identity}</bdi>
            <span className="text-muted">
              {t('common.colon')}
              {t(`history.kinds.${p.kind}`)}
            </span>
          </span>
          <span className="h-4 rounded bg-surface-2">
            <span className={`block h-4 rounded ${patternFor(p.kind)}`} style={pos(p)} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SessionPage({ project, id }: { project: string; id: string }) {
  const { t, i18n } = useTranslation();
  const canEvents = useCan('events:read');
  const q = useSession(project, id);

  const back = (
    <Link
      to="/p/$project/sessions"
      params={{ project }}
      search={{ range: '7d', room: '', identity: '', has: '' }}
      className="inline-flex items-center gap-1 text-accent"
    >
      <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {t('history.back')}
    </Link>
  );

  if (q.isPending) return <Skeleton />;
  if (q.isError) {
    const notFound = (q.error as { status?: number }).status === 404;
    return (
      <div className="flex flex-col gap-4">
        {back}
        {notFound ? (
          <EmptyState title={t('history.notFound')} />
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )}
      </div>
    );
  }
  const s = q.data;
  return (
    <div className="flex flex-col gap-5">
      {back}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold">
          <bdi dir="ltr">{s.room}</bdi>
        </h1>
        <span className="text-muted tabular-nums" dir="ltr">
          {s.durationSeconds === null ? t('history.ongoing') : formatSeconds(s.durationSeconds)}
          {t('common.dot')}
          {t('history.peakN', { count: s.peakParticipants })}
        </span>
        <span className="ms-auto flex gap-2">
          {canEvents ? (
            <Link
              to="/p/$project/events"
              params={{ project }}
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-border-strong px-3 hover:bg-accent-subtle"
            >
              <ListTree aria-hidden className="size-4" />
              {t('history.openEvents')}
            </Link>
          ) : null}
          {(['csv', 'json'] as const).map((f) => (
            <a
              key={f}
              href={exportUrl(project, s.id, f)}
              download
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-border-strong px-3 hover:bg-accent-subtle"
            >
              <Download aria-hidden className="size-4" />
              {t('history.export', { format: f.toUpperCase() })}
            </a>
          ))}
        </span>
      </div>

      <section
        aria-labelledby="bars-h"
        className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
      >
        <h2 id="bars-h" className="mb-3 text-[16px] font-semibold">
          {t('history.participantsTitle')}
        </h2>
        {s.participants.length === 0 ? (
          <p className="text-muted">{t('history.noParticipants')}</p>
        ) : (
          <Bars s={s} />
        )}
      </section>

      <section
        aria-labelledby="tl-h"
        className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
      >
        <h2 id="tl-h" className="mb-3 text-[16px] font-semibold">
          {t('history.timelineTitle')}
        </h2>
        <ol className="flex flex-col gap-1.5">
          {s.timeline.map((e, i) => (
            <li key={`${e.at}-${i}`} className="flex flex-wrap gap-x-3 text-[14px]">
              <time dateTime={e.at} className="text-muted tabular-nums" dir="ltr">
                {formatDateTime(e.at, i18n.language)}
              </time>
              <span>
                {t(`history.events.${e.type}`, {
                  who: e.name ?? e.identity ?? '',
                  source: e.trackSource ?? '',
                })}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
