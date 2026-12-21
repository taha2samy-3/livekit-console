import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Table2, TrendingUp } from 'lucide-react';
import type { OverviewDto, OverviewMetrics24h, SeriesDto, SeriesRange } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { ErrorState, Skeleton } from '../../components/ui/states';
import { api, projectPath } from '../../lib/api';
import { formatDateTime, formatRelative } from '../../lib/format';
import { useProjectEvents } from '../../lib/live';
import { formatSeconds } from '../history/SessionsPage';
import { PageHeader } from '../media/ui';
import { useRooms } from '../rooms/api';

const RANGES: SeriesRange[] = ['1h', '24h', '7d', '30d'];
const panel = 'overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-1';
const panelHead =
  'flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3';

const MIX_KEYS = ['standard', 'agent', 'sip', 'ingress', 'egress'] as const;
const MIX_COLORS: Record<(typeof MIX_KEYS)[number], string> = {
  standard: 'bg-accent',
  agent: 'bg-ok',
  sip: 'bg-info',
  ingress: 'bg-warn',
  egress: 'bg-live',
};

function StripStat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col gap-0.5 px-4 py-3">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="text-[22px] font-semibold leading-tight tabular-nums text-text">{value}</dd>
    </div>
  );
}

/**
 * Interactive inline SVG time-series chart with axes, gridlines, hover focus dot, tooltip,
 * and an accessible table toggle. Zero external chart dependencies; theme tokens only (R7).
 */
function Chart({ series }: { series: SeriesDto }) {
  const { t, i18n } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const pts = series.points;
  const max = Math.max(1, ...pts.map((p) => p.participants));
  const W = 640;
  const H = 190;
  const padStart = 34;
  const padEnd = 12;
  const padTop = 12;
  const padBottom = 26;
  const plotW = W - padStart - padEnd;
  const plotH = H - padTop - padBottom;
  const x = (i: number) => (pts.length < 2 ? padStart : padStart + (i / (pts.length - 1)) * plotW);
  const y = (v: number) => padTop + plotH - (v / max) * plotH;
  const line = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.participants).toFixed(1)}`)
    .join(' ');
  const area = `${line} L${x(pts.length - 1).toFixed(1)} ${(padTop + plotH).toFixed(1)} L${padStart} ${(padTop + plotH).toFixed(1)} Z`;
  const gridLevels = [0, 0.5, 1];
  const activePt = hoverIdx !== null ? pts[hoverIdx] : undefined;
  const timeTicks = pts.length >= 3 ? [0, Math.floor((pts.length - 1) / 2), pts.length - 1] : [];

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-h-5 text-[12px] text-muted" aria-live="polite">
          {activePt ? (
            <span className="inline-flex items-center gap-2">
              <time dateTime={activePt.at} dir="ltr" className="font-mono">
                {formatDateTime(activePt.at, i18n.language)}
              </time>
              <span className="font-semibold tabular-nums text-text">{activePt.participants}</span>
            </span>
          ) : null}
        </div>
        <Button size="sm" variant="ghost" onClick={() => setAsTable(!asTable)}>
          {asTable ? (
            <>
              <TrendingUp aria-hidden className="size-3.5" />
              {t('overview.viewChart')}
            </>
          ) : (
            <>
              <Table2 aria-hidden className="size-3.5" />
              {t('overview.viewTable')}
            </>
          )}
        </Button>
      </div>
      {asTable ? (
        <div className="max-h-56 overflow-y-auto rounded-[var(--radius-control)] border border-border">
          <table className="w-full text-start text-[13px]">
            <thead className="sticky top-0 bg-surface-2">
              <tr className="border-b border-border text-[12px] text-muted">
                <th scope="col" className="px-3 py-1.5 text-start font-medium">
                  {t('overview.time')}
                </th>
                <th scope="col" className="px-3 py-1.5 text-start font-medium">
                  {t('overview.participants')}
                </th>
              </tr>
            </thead>
            <tbody>
              {pts.map((p) => (
                <tr key={p.at} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-1 text-muted" dir="ltr">
                    {formatDateTime(p.at, i18n.language)}
                  </td>
                  <td className="px-3 py-1 tabular-nums">{p.participants}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div dir="ltr" className="w-full">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={t('overview.chartLabel', { max })}
            className="h-48 w-full select-none"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {gridLevels.map((f) => {
              const gy = y(max * f);
              return (
                <g key={f}>
                  <line
                    x1={padStart}
                    x2={W - padEnd}
                    y1={gy}
                    y2={gy}
                    className="stroke-border"
                    strokeDasharray={f === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={padStart - 6}
                    y={gy + 4}
                    textAnchor="end"
                    className="fill-muted text-[10px] tabular-nums"
                  >
                    {Math.round(max * f)}
                  </text>
                </g>
              );
            })}
            {pts.length > 0 ? (
              <>
                <path d={area} className="fill-accent-subtle" />
                <path
                  d={line}
                  className="stroke-accent"
                  fill="none"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : null}
            {timeTicks.map((idx) => {
              const pt = pts[idx]!;
              return (
                <text
                  key={idx}
                  x={x(idx)}
                  y={H - 6}
                  textAnchor={idx === 0 ? 'start' : idx === pts.length - 1 ? 'end' : 'middle'}
                  className="fill-muted text-[10px]"
                >
                  {pt.at.slice(11, 16)}
                </text>
              );
            })}
            {activePt && hoverIdx !== null ? (
              <g>
                <line
                  x1={x(hoverIdx)}
                  x2={x(hoverIdx)}
                  y1={padTop}
                  y2={padTop + plotH}
                  className="stroke-border-strong"
                  strokeWidth="1"
                />
                <circle
                  cx={x(hoverIdx)}
                  cy={y(activePt.participants)}
                  r="4"
                  className="fill-accent stroke-surface-1"
                  strokeWidth="2"
                />
              </g>
            ) : null}
            {pts.map((p, i) => (
              <rect
                key={p.at}
                x={x(i) - plotW / Math.max(2, pts.length * 2)}
                y={padTop}
                width={plotW / Math.max(1, pts.length)}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
              />
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}

function MixBar({ m }: { m: OverviewMetrics24h }) {
  const { t } = useTranslation();
  const total = MIX_KEYS.reduce((n, k) => n + m.participantMix[k], 0);
  if (total === 0) return <p className="text-[13px] text-muted">{t('overview.noConnections')}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2">
        {MIX_KEYS.map((k) => {
          const pct = (m.participantMix[k] / total) * 100;
          if (pct <= 0) return null;
          return (
            <div
              key={k}
              className={MIX_COLORS[k]}
              style={{ inlineSize: `${pct}%` }}
              title={`${t(`history.kinds.${k}`)}: ${m.participantMix[k]}`}
            />
          );
        })}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
        {MIX_KEYS.map((k) =>
          m.participantMix[k] > 0 ? (
            <li key={k} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={`size-2 rounded-full ${MIX_COLORS[k]}`} />
              <span>{t(`history.kinds.${k}`)}</span>
              <span className="font-medium tabular-nums text-text">{m.participantMix[k]}</span>
            </li>
          ) : null,
        )}
      </ul>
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
  const rooms = useRooms(project);

  if (overview.isPending) return <Skeleton />;
  if (overview.isError)
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  const m = o.metrics24h;
  const maxReason = Math.max(1, ...(m?.disconnectReasons.map((r) => r.count) ?? [1]));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('overview.title')} />

      {/* Compact hairline KPI strip (no blocky metric-card grid) */}
      <dl className="grid grid-cols-2 divide-y divide-border rounded-[var(--radius-card)] border border-border bg-surface-1 sm:grid-cols-3 lg:grid-cols-6 lg:divide-x lg:divide-y-0">
        <StripStat label={t('overview.liveRooms')} value={o.kpis.liveRooms} />
        <StripStat label={t('overview.participants')} value={o.kpis.participants} />
        <StripStat label={t('overview.recording')} value={o.kpis.recording} />
        <StripStat label={t('overview.sip')} value={o.kpis.roomsWithSip} />
        <StripStat label={t('overview.agents')} value={o.kpis.roomsWithAgent} />
        <StripStat
          label={t('overview.abortRate')}
          value={m ? `${m.abortRate}%` : t('overview.na')}
        />
      </dl>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section aria-labelledby="trend-h" className={panel}>
          <div className={panelHead}>
            <h2 id="trend-h" className="text-[14px] font-semibold">
              {t('overview.trend')}
            </h2>
            <div className="flex gap-1" role="group" aria-label={t('history.range')}>
              {RANGES.map((r) => (
                <Button
                  key={r}
                  size="sm"
                  variant={r === range ? 'primary' : 'ghost'}
                  aria-pressed={r === range}
                  onClick={() => setRange(r)}
                >
                  {t(`overview.ranges.${r}`)}
                </Button>
              ))}
            </div>
          </div>
          <div className="p-4">
            {series.isPending ? (
              <Skeleton rows={3} />
            ) : series.isError ? (
              <ErrorState error={series.error} onRetry={() => void series.refetch()} />
            ) : (
              <Chart series={series.data} />
            )}
          </div>
        </section>

        <section aria-labelledby="health-h" className={panel}>
          <div className={panelHead}>
            <h2 id="health-h" className="text-[14px] font-semibold">
              {t('overview.health')}
            </h2>
          </div>
          <ul className="flex flex-col divide-y divide-border text-[13.5px]">
            <li className="flex items-center justify-between gap-2 px-4 py-3">
              <span className="text-muted">{t('overview.livekit')}</span>
              <StatusBadge status={o.health.livekit === 'ok' ? 'ok' : 'error'}>
                {o.health.livekit === 'ok'
                  ? o.health.nodes !== null
                    ? t('overview.nodes', { count: o.health.nodes })
                    : t('overview.reachable')
                  : t('overview.unreachable')}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between gap-2 px-4 py-3">
              <span className="text-muted">{t('overview.webhooks')}</span>
              {o.health.lastWebhookAt ? (
                <StatusBadge status="ok">
                  {formatRelative(o.health.lastWebhookAt, i18n.language)}
                </StatusBadge>
              ) : (
                <StatusBadge status="warn">{t('overview.noWebhooks')}</StatusBadge>
              )}
            </li>
            {m ? (
              <>
                <li className="flex items-center justify-between gap-2 px-4 py-3">
                  <span className="text-muted">{t('overview.egress24h')}</span>
                  <StatusBadge status={m.egressFailed > 0 ? 'warn' : 'ok'}>
                    {t('overview.ratioOkFail', { ok: m.egressSucceeded, fail: m.egressFailed })}
                  </StatusBadge>
                </li>
                <li className="flex items-center justify-between gap-2 px-4 py-3">
                  <span className="text-muted">{t('overview.sip24h')}</span>
                  <StatusBadge status={m.sipCallsFailed > 0 ? 'warn' : 'ok'}>
                    {t('overview.sipSummary', {
                      total: m.sipCallsTotal,
                      fail: m.sipCallsFailed,
                    })}
                  </StatusBadge>
                </li>
              </>
            ) : null}
          </ul>
        </section>
      </div>

      {m ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <section aria-labelledby="usage-h" className={panel}>
            <div className={panelHead}>
              <h2 id="usage-h" className="text-[14px] font-semibold">
                {t('overview.usage24h')}
              </h2>
            </div>
            <div className="flex flex-col gap-4 p-4">
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <dt className="text-[12px] text-muted">{t('overview.connections')}</dt>
                  <dd className="text-[18px] font-semibold tabular-nums">{m.connectionsTotal}</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-muted">{t('overview.aborted')}</dt>
                  <dd className="text-[18px] font-semibold tabular-nums">{m.connectionsAborted}</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-muted">{t('overview.minutes')}</dt>
                  <dd className="text-[18px] font-semibold tabular-nums">{m.connectionMinutes}</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-muted">{t('overview.durationP50P95')}</dt>
                  <dd className="text-[16px] font-semibold tabular-nums" dir="ltr">
                    {m.medianDurationSec !== null
                      ? formatSeconds(m.medianDurationSec)
                      : t('overview.na')}
                    {t('common.dot')}
                    {m.p95DurationSec !== null ? formatSeconds(m.p95DurationSec) : t('overview.na')}
                  </dd>
                </div>
              </dl>
              <div className="border-t border-border pt-3">
                <p className="mb-2 text-[12px] font-medium text-muted">
                  {t('overview.participantMix')}
                </p>
                <MixBar m={m} />
              </div>
            </div>
          </section>

          <section aria-labelledby="disc-h" className={panel}>
            <div className={panelHead}>
              <h2 id="disc-h" className="text-[14px] font-semibold">
                {t('overview.disconnectReasons')}
              </h2>
            </div>
            <div className="p-4">
              {m.disconnectReasons.length === 0 ? (
                <p className="text-[13px] text-muted">{t('overview.noDisconnects')}</p>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {m.disconnectReasons.map((r) => (
                    <li key={r.reason} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <bdi dir="ltr" className="truncate font-mono text-[12px]">
                          {r.reason}
                        </bdi>
                        <span className="tabular-nums text-muted">{r.count}</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ inlineSize: `${(r.count / maxReason) * 100}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="rooms-h" className={panel}>
          <div className={panelHead}>
            <h2 id="rooms-h" className="text-[14px] font-semibold">
              {t('overview.activeRooms')}
            </h2>
            <Link
              to="/p/$project/rooms"
              params={{ project }}
              className="text-[13px] text-accent underline-offset-4 hover:underline"
            >
              {t('overview.viewAll')}
            </Link>
          </div>
          {!rooms.data || rooms.data.length === 0 ? (
            <p className="p-4 text-[13px] text-muted">{t('rooms.emptyTitle')}</p>
          ) : (
            <ul className="divide-y divide-border text-[13.5px]">
              {rooms.data.slice(0, 6).map((r) => (
                <li
                  key={r.sid}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-surface-2"
                >
                  <Link
                    to="/p/$project/rooms/$room"
                    params={{ project, room: r.name }}
                    className="truncate font-medium text-accent underline-offset-4 hover:underline"
                  >
                    <bdi dir="ltr">{r.name}</bdi>
                  </Link>
                  <span className="flex shrink-0 items-center gap-2">
                    {r.activeRecording ? (
                      <StatusBadge status="recording">{t('overview.recording')}</StatusBadge>
                    ) : null}
                    <span className="tabular-nums text-muted">
                      {t('overview.participantsCount', { count: r.numParticipants })}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="recent-h" className={panel}>
          <div className={panelHead}>
            <h2 id="recent-h" className="text-[14px] font-semibold">
              {t('overview.recent')}
            </h2>
          </div>
          {o.recent.length === 0 ? (
            <p className="p-4 text-[13px] text-muted">{t('overview.noRecent')}</p>
          ) : (
            <ol className="divide-y divide-border text-[13px]">
              {o.recent.map((e, i) => (
                <li
                  key={`${e.at}-${i}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5"
                >
                  <time dateTime={e.at} className="font-mono text-[12px] text-muted" dir="ltr">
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
                      className="ms-auto text-accent underline-offset-4 hover:underline"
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
    </div>
  );
}
