import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { OverviewDto, SeriesDto, SeriesRange } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { ErrorState, Skeleton } from '../../components/ui/states';
import { api, projectPath } from '../../lib/api';
import { formatDateTime, formatRelative } from '../../lib/format';
import { useProjectEvents } from '../../lib/live';

const RANGES: SeriesRange[] = ['1h', '24h', '7d', '30d'];
const card = 'rounded-[var(--radius-card)] border border-border bg-surface-1 p-4';

function Kpi({ label, value }: { label: string; value: number }) {
  return (
    <div className={card}>
      <p className="text-[12px] text-muted">{label}</p>
      <p className="mt-1 text-[28px] font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/** Line chart as inline SVG. Colours come from tokens; the data is also offered as a table (a11y). */
function Chart({ series }: { series: SeriesDto }) {
  const { t, i18n } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  const pts = series.points;
  const max = Math.max(1, ...pts.map((p) => p.participants));
  const W = 600;
  const H = 160;
  const x = (i: number) => (pts.length < 2 ? 0 : (i / (pts.length - 1)) * W);
  const y = (v: number) => H - (v / max) * (H - 8) - 4;
  const line = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.participants).toFixed(1)}`)
    .join(' ');
  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Button variant="ghost" onClick={() => setAsTable(!asTable)}>
          {asTable ? t('overview.viewChart') : t('overview.viewTable')}
        </Button>
      </div>
      {asTable ? (
        <div className="max-h-48 overflow-y-auto">
          <table className="w-full text-start text-[13px]">
            <thead>
              <tr className="text-muted">
                <th scope="col" className="py-1 text-start font-medium">
                  {t('overview.time')}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t('overview.participants')}
                </th>
              </tr>
            </thead>
            <tbody>
              {pts.map((p) => (
                <tr key={p.at}>
                  <td className="py-0.5 text-muted" dir="ltr">
                    {formatDateTime(p.at, i18n.language)}
                  </td>
                  <td className="py-0.5 tabular-nums">{p.participants}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={t('overview.chartLabel', { max })}
          className="h-40 w-full"
          preserveAspectRatio="none"
        >
          <path d={`${line} L${W} ${H} L0 ${H} Z`} className="fill-accent-subtle" />
          <path
            d={line}
            className="stroke-accent"
            fill="none"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
    </div>
  );
}

export function OverviewPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  useProjectEvents(project);
  const [range, setRange] = useState<SeriesRange>('24h');
  const overview = useQuery({
    queryKey: ['overview', project],
    queryFn: () => api<OverviewDto>(projectPath(project, '/overview')),
    refetchInterval: 15_000,
  });
  const series = useQuery({
    queryKey: ['overview-series', project, range],
    queryFn: () => api<SeriesDto>(projectPath(project, `/overview/series?range=${range}`)),
    refetchInterval: 60_000,
  });

  if (overview.isPending) return <Skeleton />;
  if (overview.isError)
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[24px] font-semibold">{t('overview.title')}</h1>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Kpi label={t('overview.liveRooms')} value={o.kpis.liveRooms} />
        <Kpi label={t('overview.participants')} value={o.kpis.participants} />
        <Kpi label={t('overview.recording')} value={o.kpis.recording} />
        <Kpi label={t('overview.sip')} value={o.kpis.roomsWithSip} />
        <Kpi label={t('overview.agents')} value={o.kpis.roomsWithAgent} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section aria-labelledby="trend-h" className={card}>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 id="trend-h" className="text-[16px] font-semibold">
              {t('overview.trend')}
            </h2>
            <div className="ms-auto flex gap-1" role="group" aria-label={t('history.range')}>
              {RANGES.map((r) => (
                <Button
                  key={r}
                  variant={r === range ? 'primary' : 'ghost'}
                  aria-pressed={r === range}
                  onClick={() => setRange(r)}
                >
                  {t(`overview.ranges.${r}`)}
                </Button>
              ))}
            </div>
          </div>
          {series.isPending ? (
            <Skeleton rows={3} />
          ) : series.isError ? (
            <ErrorState error={series.error} onRetry={() => void series.refetch()} />
          ) : (
            <Chart series={series.data} />
          )}
        </section>

        <section aria-labelledby="health-h" className={card}>
          <h2 id="health-h" className="mb-2 text-[16px] font-semibold">
            {t('overview.health')}
          </h2>
          <ul className="flex flex-col gap-2 text-[14px]">
            <li className="flex items-center justify-between gap-2">
              {t('overview.livekit')}
              <StatusBadge status={o.health.livekit === 'ok' ? 'ok' : 'error'}>
                {o.health.livekit === 'ok'
                  ? o.health.nodes !== null
                    ? t('overview.nodes', { count: o.health.nodes })
                    : t('overview.reachable')
                  : t('overview.unreachable')}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between gap-2">
              {t('overview.webhooks')}
              {o.health.lastWebhookAt ? (
                <StatusBadge status="ok">
                  {formatRelative(o.health.lastWebhookAt, i18n.language)}
                </StatusBadge>
              ) : (
                <StatusBadge status="warn">{t('overview.noWebhooks')}</StatusBadge>
              )}
            </li>
          </ul>
        </section>
      </div>

      <section aria-labelledby="recent-h" className={card}>
        <h2 id="recent-h" className="mb-2 text-[16px] font-semibold">
          {t('overview.recent')}
        </h2>
        {o.recent.length === 0 ? (
          <p className="text-muted">{t('overview.noRecent')}</p>
        ) : (
          <ol className="flex flex-col gap-1.5 text-[14px]">
            {o.recent.map((e, i) => (
              <li key={`${e.at}-${i}`} className="flex flex-wrap gap-x-3">
                <time dateTime={e.at} className="text-muted" dir="ltr">
                  {formatDateTime(e.at, i18n.language)}
                </time>
                <span>
                  {t(`overview.events.${e.event}`, {
                    defaultValue: e.event,
                    who: e.identity ?? '',
                  })}
                </span>
                {e.room ? (
                  <Link
                    to="/p/$project/rooms/$room"
                    params={{ project, room: e.room }}
                    className="text-accent underline-offset-4 hover:underline"
                  >
                    <bdi dir="ltr">{e.room}</bdi>
                  </Link>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
