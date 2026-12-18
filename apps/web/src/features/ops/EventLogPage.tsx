import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, ExternalLink, Play, Plus, Radio, Save, Trash2, X } from 'lucide-react';
import {
  EXPLORER_AGGS,
  EXPLORER_FIELDS,
  WIDE_EVENT_TYPES,
  type ExplorerField,
  type ExplorerFilter,
  type ExplorerQuery,
  type SavedViewDto,
  type WideEventDto,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { SideSheet } from '../../components/ui/Dialog';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { Field, PageHeader, Table, formatMs, input } from '../media/ui';
import {
  traceUrl,
  useDeleteView,
  useExplorer,
  useSaveView,
  useSavedViews,
  useTail,
  useTraceLink,
} from './api';
import { toCsv } from './export';

const RANGES = {
  '1h': 3600_000,
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
} as const;
type Range = keyof typeof RANGES;
const FIELDS = Object.keys(EXPLORER_FIELDS) as ExplorerField[];
const OPS: ExplorerFilter['op'][] = ['eq', 'neq', 'in', 'contains', 'gt', 'lt', 'exists'];
type Draft = {
  type: (typeof WIDE_EVENT_TYPES)[number];
  range: Range;
  filters: Array<{ field: ExplorerField; op: ExplorerFilter['op']; value: string }>;
  groupBy: ExplorerField[];
  agg: (typeof EXPLORER_AGGS)[number];
  aggField: ExplorerField | '';
};
const EMPTY: Draft = {
  type: 'participant.session',
  range: '24h',
  filters: [],
  groupBy: ['kind'],
  agg: 'count',
  aggField: '',
};

/** Draft → API query; the window ends now. */
export function toQuery(d: Draft, now = Date.now()): ExplorerQuery {
  return {
    type: d.type,
    from: new Date(now - RANGES[d.range]).toISOString(),
    to: new Date(now + 60_000).toISOString(),
    filters: d.filters.map((f) => ({
      field: f.field,
      op: f.op,
      ...(f.op === 'exists'
        ? {}
        : f.op === 'in'
          ? {
              value: f.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : f.op === 'gt' || f.op === 'lt'
            ? { value: Number(f.value) }
            : { value: f.value }),
    })),
    groupBy: d.groupBy,
    agg: d.agg,
    ...(d.aggField ? { aggField: d.aggField } : {}),
  };
}

function download(name: string, type: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

/** doc/06 §2.5b Event Log Explorer: filter, group, aggregate, save views, follow, export. */
export function EventLogPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const canAudit = useCan('audit:read');
  const types = WIDE_EVENT_TYPES.filter((x) => canAudit || !x.startsWith('console.'));
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [query, setQuery] = useState<ExplorerQuery | null>(() => toQuery(EMPTY));
  const [follow, setFollow] = useState<{ room?: string; identity?: string } | null>(null);
  const [followInput, setFollowInput] = useState('');
  const [selected, setSelected] = useState<WideEventDto | null>(null);
  const [viewName, setViewName] = useState('');
  const res = useExplorer(project, follow ? null : query);
  const tail = useTail(project, follow);
  const views = useSavedViews(project);
  const save = useSaveView(project);
  const delView = useDeleteView(project);
  const toast = useToast();
  const events = (follow ? tail.data : res.data?.events) ?? [];
  const up = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  const loadView = (v: SavedViewDto) => {
    const q = v.query;
    const d: Draft = {
      type: q.type as Draft['type'],
      range: (q.range as Range) ?? '24h',
      filters: (q.filters ?? []).map((f) => ({
        field: f.field,
        op: f.op,
        value: Array.isArray(f.value) ? f.value.join(', ') : String(f.value ?? ''),
      })),
      groupBy: q.groupBy ?? [],
      agg: q.agg ?? 'count',
      aggField: q.aggField ?? '',
    };
    setDraft(d);
    setFollow(null);
    setQuery(toQuery(d));
  };

  const groupCols = query?.groupBy ?? [];
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('events.title')}>
        <Button
          size="sm"
          onClick={() => download('events.csv', 'text/csv', toCsv(events))}
          disabled={!events.length}
        >
          <Download aria-hidden className="size-3.5" />
          {t('events.exportCsv')}
        </Button>
        <Button
          size="sm"
          onClick={() =>
            download('events.json', 'application/json', JSON.stringify(events, null, 2))
          }
          disabled={!events.length}
        >
          <Download aria-hidden className="size-3.5" />
          {t('events.exportJson')}
        </Button>
      </PageHeader>

      <form
        className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          setFollow(null);
          setQuery(toQuery(draft));
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('events.type')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={draft.type}
                onChange={(e) => up({ type: e.target.value as Draft['type'] })}
              >
                {types.map((x) => (
                  <option key={x} value={x}>
                    {t(`events.types.${x.replace('.', '_')}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('events.range')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={draft.range}
                onChange={(e) => up({ range: e.target.value as Range })}
              >
                {(Object.keys(RANGES) as Range[]).map((r) => (
                  <option key={r} value={r}>
                    {t(`events.ranges.${r}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('events.agg')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={draft.agg}
                onChange={(e) => up({ agg: e.target.value as Draft['agg'] })}
              >
                {EXPLORER_AGGS.map((a) => (
                  <option key={a} value={a}>
                    {t(`events.aggs.${a}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {draft.agg !== 'count' ? (
            <Field label={t('events.aggField')}>
              {(p) => (
                <select
                  {...p}
                  className={input}
                  value={draft.aggField}
                  onChange={(e) => up({ aggField: e.target.value as ExplorerField })}
                >
                  <option value="">{t('common.none')}</option>
                  {FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">{t('events.filters')}</legend>
          {draft.filters.map((f, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t('events.field')}
                className={`${input} w-44`}
                value={f.field}
                onChange={(e) =>
                  up({
                    filters: draft.filters.map((x, j) =>
                      j === i ? { ...x, field: e.target.value as ExplorerField } : x,
                    ),
                  })
                }
              >
                {FIELDS.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <select
                aria-label={t('events.op')}
                className={`${input} w-36`}
                value={f.op}
                onChange={(e) =>
                  up({
                    filters: draft.filters.map((x, j) =>
                      j === i ? { ...x, op: e.target.value as ExplorerFilter['op'] } : x,
                    ),
                  })
                }
              >
                {OPS.map((o) => (
                  <option key={o} value={o}>
                    {t(`events.ops.${o}`)}
                  </option>
                ))}
              </select>
              {f.op !== 'exists' ? (
                <input
                  aria-label={t('events.value')}
                  dir="ltr"
                  className={`${input} w-56`}
                  value={f.value}
                  onChange={(e) =>
                    up({
                      filters: draft.filters.map((x, j) =>
                        j === i ? { ...x, value: e.target.value } : x,
                      ),
                    })
                  }
                />
              ) : null}
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('events.removeFilter')}
                onClick={() => up({ filters: draft.filters.filter((_, j) => j !== i) })}
              >
                <X aria-hidden className="size-4" />
              </Button>
            </div>
          ))}
          {draft.filters.length < 10 ? (
            <Button
              size="sm"
              className="self-start"
              onClick={() =>
                up({ filters: [...draft.filters, { field: 'kind', op: 'eq', value: '' }] })
              }
            >
              <Plus aria-hidden className="size-3.5" />
              {t('events.addFilter')}
            </Button>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="mb-1 font-medium">{t('events.groupBy')}</legend>
          {[0, 1].map((i) => (
            <select
              key={i}
              aria-label={t('events.groupByN', { n: i + 1 })}
              className={`${input} w-44`}
              value={draft.groupBy[i] ?? ''}
              onChange={(e) => {
                const g = [...draft.groupBy];
                if (e.target.value) g[i] = e.target.value as ExplorerField;
                else g.splice(i, 1);
                up({ groupBy: g.filter(Boolean) });
              }}
            >
              <option value="">{t('common.none')}</option>
              {FIELDS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          ))}
          <Button type="submit" variant="primary" className="ms-auto">
            <Play aria-hidden className="size-4" />
            {t('events.run')}
          </Button>
        </fieldset>
      </form>

      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('events.views')}>
          {(p) => (
            <select
              {...p}
              className={`${input} w-56`}
              value=""
              onChange={(e) => {
                const v = views.data?.find((x) => x.id === e.target.value);
                if (v) loadView(v);
              }}
            >
              <option value="">{t('events.pickView')}</option>
              {views.data?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('events.viewName')}>
          {(p) => (
            <input
              {...p}
              className={`${input} w-48`}
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
            />
          )}
        </Field>
        <Button
          disabled={!viewName.trim()}
          loading={save.isPending}
          onClick={() => {
            const q = toQuery(draft);
            save.mutate(
              {
                name: viewName.trim(),
                query: {
                  type: q.type,
                  filters: q.filters ?? [],
                  groupBy: q.groupBy ?? [],
                  agg: q.agg ?? 'count',
                  ...(q.aggField ? { aggField: q.aggField } : {}),
                  range: draft.range,
                },
              },
              { onSuccess: () => setViewName(''), onError: (e) => toast.error(e) },
            );
          }}
        >
          <Save aria-hidden className="size-4" />
          {t('events.saveView')}
        </Button>
        {views.data?.length ? (
          <ul className="flex flex-wrap gap-1" aria-label={t('events.views')}>
            {views.data.map((v) => (
              <li key={v.id}>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('events.deleteView', { name: v.name })}
                  onClick={() => delView.mutate(v.id, { onError: (e) => toast.error(e) })}
                >
                  <Trash2 aria-hidden className="size-3.5" />
                  {v.name}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <span className="ms-auto flex items-end gap-2">
          <Field label={t('events.follow')} hint={t('events.followHint')}>
            {(p) => (
              <input
                {...p}
                dir="ltr"
                className={`${input} w-48`}
                value={followInput}
                onChange={(e) => setFollowInput(e.target.value)}
              />
            )}
          </Field>
          <Button
            variant={follow ? 'primary' : 'secondary'}
            aria-pressed={!!follow}
            onClick={() => {
              const v = followInput.trim();
              if (follow || !v) return setFollow(null);
              setFollow(v.startsWith('@') ? { identity: v.slice(1) } : { room: v });
            }}
          >
            <Radio aria-hidden className="size-4" />
            {follow ? t('events.stopFollow') : t('events.startFollow')}
          </Button>
        </span>
      </div>

      {!follow && res.data && groupCols.length + 1 > 0 ? (
        <Table
          caption={t('events.groups')}
          columns={[...groupCols, t('events.value'), t('events.count')]}
          rows={res.data.groups.map((g, i) => ({
            key: String(i),
            cells: [
              ...groupCols.map((c) => g.keys[c] ?? '∅'),
              g.value === null ? '' : Number(g.value.toFixed(2)),
              g.count,
            ],
          }))}
        />
      ) : null}
      {!follow && res.data ? (
        <p className="text-[12px] text-muted">{t('events.took', { ms: res.data.tookMs })}</p>
      ) : null}

      {(follow ? tail.isPending : res.isPending) ? (
        <Skeleton />
      ) : (follow ? tail.isError : res.isError) ? (
        <ErrorState error={follow ? tail.error : res.error} />
      ) : events.length === 0 ? (
        <EmptyState title={t('events.empty')} />
      ) : (
        <Table
          caption={t('events.list')}
          columns={[
            t('events.time'),
            t('events.type'),
            t('events.room'),
            t('events.identity'),
            t('events.kind'),
            t('events.status'),
            t('events.duration'),
          ]}
          rows={events.map((e) => ({
            key: e.id,
            cells: [
              <button
                key="t"
                type="button"
                className="text-accent underline-offset-2 hover:underline"
                onClick={() => setSelected(e)}
              >
                <time dateTime={e.tsEnd}>{formatDateTime(e.tsEnd, i18n.language)}</time>
              </button>,
              e.type,
              <bdi key="r" dir="ltr">
                {e.room}
              </bdi>,
              <bdi key="i" dir="ltr">
                {e.identity}
              </bdi>,
              e.kind ?? '',
              e.status ?? '',
              formatMs(e.durationMs),
            ],
          }))}
        />
      )}
      <EventDetail event={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

function EventDetail({ event, onClose }: { event: WideEventDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const link = useTraceLink();
  const url = useMemo(() => traceUrl(link.data, event?.traceId ?? null), [link.data, event]);
  return (
    <SideSheet open={!!event} onOpenChange={(o) => !o && onClose()} title={t('events.detail')}>
      {event ? (
        <div className="flex flex-col gap-3">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 self-start text-accent underline"
            >
              <ExternalLink aria-hidden className="size-4" />
              {t('events.openTrace')}
            </a>
          ) : null}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            {Object.entries({ ...event, attrs: undefined }).map(([k, v]) =>
              v === undefined || v === null ? null : (
                <div key={k} className="contents">
                  <dt className="text-muted">{k}</dt>
                  <dd dir="ltr" className="break-all font-mono">
                    {String(v)}
                  </dd>
                </div>
              ),
            )}
          </dl>
          <pre
            dir="ltr"
            className="overflow-auto rounded border border-border bg-surface-1 p-3 text-[12px]"
          >
            {JSON.stringify(event.attrs, null, 2)}
          </pre>
        </div>
      ) : null}
    </SideSheet>
  );
}
