import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Search, Settings, ShieldCheck, Terminal } from 'lucide-react';
import type { McpToolInfoDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useCan, useMe } from '../../lib/session';
import { PageHeader, Table, input } from '../media/ui';
import { Section } from '../ops/ui';
import { useProjectMcp } from './api';

type SnippetId = 'claudeCode' | 'jsonConfig' | 'inspector';

function CodeSnippet({
  title,
  description,
  code,
  copyLabel,
}: {
  title: string;
  description: string;
  code: string;
  copyLabel: string;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface-2 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-[13.5px] font-medium text-text">{title}</h3>
          <p className="text-[12.5px] text-muted">{description}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void copy()}
          aria-label={copied ? t('common.copied') : t('common.copy', { what: copyLabel })}
        >
          {copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
          {copied ? t('common.copied') : t('mcp.copy')}
        </Button>
      </div>
      <pre
        dir="ltr"
        className="overflow-x-auto rounded-[var(--radius-control)] border border-border bg-surface-1 p-3 font-mono text-[12.5px] leading-relaxed text-text"
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

function kindStatus(kind: McpToolInfoDto['kind']): 'ok' | 'info' | 'warn' {
  if (kind === 'read') return 'ok';
  if (kind === 'destructive') return 'warn';
  return 'info';
}

/** Dedicated MCP server page (/p/:project/mcp): status, setup guide, and tool catalog. */
export function McpPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const canProjectSettings = useCan('project:settings');
  const q = useProjectMcp(project);
  const [snippet, setSnippet] = useState<SnippetId>('claudeCode');
  const [search, setSearch] = useState('');
  const [onlyAllowed, setOnlyAllowed] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | McpToolInfoDto['kind']>('all');

  const snippets = useMemo(() => {
    if (!q.data) return null;
    const ep = q.data.endpoint;
    const jsonConfig = JSON.stringify(
      {
        mcpServers: {
          'livekit-console': {
            type: 'http',
            url: ep,
          },
        },
      },
      null,
      2,
    );
    return {
      claudeCode: `claude mcp add --transport http livekit-console ${ep}`,
      jsonConfig,
      inspector: `npx @modelcontextprotocol/inspector`,
    };
  }, [q.data]);

  const filteredTools = useMemo(() => {
    const tools = q.data?.tools ?? [];
    const needle = search.trim().toLowerCase();
    return tools.filter((tool) => {
      if (onlyAllowed && !tool.allowed) return false;
      if (kindFilter !== 'all' && tool.kind !== kindFilter) return false;
      if (!needle) return true;
      return (
        tool.name.toLowerCase().includes(needle) ||
        tool.title.toLowerCase().includes(needle) ||
        tool.description.toLowerCase().includes(needle) ||
        (tool.permission ?? '').toLowerCase().includes(needle)
      );
    });
  }, [q.data, search, onlyAllowed, kindFilter]);

  const allowedCount = (q.data?.tools ?? []).filter((tool) => tool.allowed).length;
  const totalCount = q.data?.tools.length ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('mcp.title')}>
        <div className="flex flex-wrap items-center gap-2">
          {canProjectSettings ? (
            <Link
              to="/p/$project/settings"
              params={{ project }}
              className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-3 text-[13.5px] font-medium text-text hover:bg-accent-subtle"
            >
              <Settings aria-hidden className="size-4" />
              {t('mcp.projectSettings')}
            </Link>
          ) : null}
          {me.isPlatformAdmin ? (
            <Link
              to="/platform"
              className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-3 text-[13.5px] font-medium text-text hover:bg-accent-subtle"
            >
              <ShieldCheck aria-hidden className="size-4" />
              {t('mcp.platformSettings')}
            </Link>
          ) : null}
        </div>
      </PageHeader>
      <p className="-mt-3 max-w-3xl text-[14px] text-muted">{t('mcp.subtitle')}</p>

      {q.isPending ? (
        <Skeleton rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <Section title={t('mcp.statusTitle')}>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={q.data.effectiveEnabled ? 'ok' : 'warn'}>
                {q.data.effectiveEnabled ? t('mcp.active') : t('mcp.disabled')}
              </StatusBadge>
              <StatusBadge status={q.data.effectiveWriteEnabled ? 'ok' : 'info'}>
                {q.data.effectiveWriteEnabled ? t('mcp.writesActive') : t('mcp.writesOff')}
              </StatusBadge>
              <StatusBadge status="info">
                {t('mcp.allowedSummary', { allowed: allowedCount, total: totalCount })}
              </StatusBadge>
            </div>
            {!q.data.platformEnabled ? (
              <p role="note" className="text-[13px] text-warn">
                {t('mcp.platformOffNote')}
              </p>
            ) : !q.data.projectAllowed ? (
              <p role="note" className="text-[13px] text-warn">
                {t('mcp.projectOffNote')}
              </p>
            ) : null}
            <dl className="grid gap-3 text-[13px] md:grid-cols-3">
              <div className="flex flex-col gap-1">
                <dt className="text-muted">{t('mcp.endpoint')}</dt>
                <dd>
                  <IdText value={q.data.endpoint} label={t('mcp.endpoint')} max={80} />
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-muted">{t('mcp.resourceMetadata')}</dt>
                <dd>
                  <IdText
                    value={q.data.resourceMetadata}
                    label={t('mcp.resourceMetadata')}
                    max={80}
                  />
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-muted">{t('mcp.issuer')}</dt>
                <dd>
                  <IdText value={q.data.issuer} label={t('mcp.issuer')} max={80} />
                </dd>
              </div>
            </dl>
          </Section>

          <Section title={t('mcp.guideTitle')}>
            <p className="text-[13.5px] text-muted">{t('mcp.guideIntro')}</p>
            <ol className="list-decimal space-y-1.5 ps-5 text-[13.5px] text-text">
              <li>{t('mcp.step1')}</li>
              <li>{t('mcp.step2', { project })}</li>
              <li>{t('mcp.step3')}</li>
            </ol>

            <div
              className="flex flex-wrap gap-1.5 pt-1"
              role="tablist"
              aria-label={t('mcp.clientsLabel')}
            >
              {(['claudeCode', 'jsonConfig', 'inspector'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={snippet === id}
                  onClick={() => setSnippet(id)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 text-[13px] font-medium transition-colors ${
                    snippet === id
                      ? 'border-accent bg-accent-subtle text-accent'
                      : 'border-border bg-surface-1 text-muted hover:text-text'
                  }`}
                >
                  <Terminal aria-hidden className="size-3.5" />
                  {t(`mcp.tabs.${id}`)}
                </button>
              ))}
            </div>

            {snippets ? (
              snippet === 'claudeCode' ? (
                <CodeSnippet
                  title={t('mcp.snippets.claudeCodeTitle')}
                  description={t('mcp.snippets.claudeCodeDesc')}
                  code={snippets.claudeCode}
                  copyLabel={t('mcp.tabs.claudeCode')}
                />
              ) : snippet === 'jsonConfig' ? (
                <CodeSnippet
                  title={t('mcp.snippets.jsonConfigTitle')}
                  description={t('mcp.snippets.jsonConfigDesc')}
                  code={snippets.jsonConfig}
                  copyLabel={t('mcp.tabs.jsonConfig')}
                />
              ) : (
                <CodeSnippet
                  title={t('mcp.snippets.inspectorTitle')}
                  description={t('mcp.snippets.inspectorDesc', { endpoint: q.data.endpoint })}
                  code={snippets.inspector}
                  copyLabel={t('mcp.tabs.inspector')}
                />
              )
            ) : null}

            <div className="grid gap-2 rounded-[var(--radius-card)] border border-border bg-surface-2 p-3 text-[13px] sm:grid-cols-2">
              <p className="text-muted">{t('mcp.securityAudit')}</p>
              <p className="text-muted">{t('mcp.securityLimits')}</p>
              <p className="text-muted">{t('mcp.securityUntrusted')}</p>
              <p className="text-muted">{t('mcp.securityExcluded')}</p>
            </div>
          </Section>

          <Section title={t('mcp.catalogTitle')}>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-56 flex-1">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('mcp.searchPlaceholder')}
                  aria-label={t('mcp.searchPlaceholder')}
                  className={`${input} w-full ps-8`}
                />
              </div>
              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as 'all' | McpToolInfoDto['kind'])}
                aria-label={t('mcp.filterKind')}
                className={input}
              >
                <option value="all">{t('mcp.kindAll')}</option>
                <option value="read">{t('mcp.kind.read')}</option>
                <option value="write">{t('mcp.kind.write')}</option>
                <option value="destructive">{t('mcp.kind.destructive')}</option>
              </select>
              <label className="flex items-center gap-2 px-1 text-[13px] text-text">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={onlyAllowed}
                  onChange={(e) => setOnlyAllowed(e.target.checked)}
                />
                {t('mcp.onlyAllowed')}
              </label>
            </div>

            {filteredTools.length === 0 ? (
              <EmptyState title={t('mcp.emptyTitle')} body={t('mcp.emptyBody')} />
            ) : (
              <Table
                caption={t('mcp.catalogTitle')}
                columns={[
                  t('mcp.col.tool'),
                  t('mcp.col.kind'),
                  t('mcp.col.permission'),
                  t('mcp.col.access'),
                  t('mcp.col.description'),
                ]}
                rows={filteredTools.map((tool) => ({
                  key: tool.name,
                  cells: [
                    <div key="name" className="flex flex-col">
                      <bdi dir="ltr" className="font-mono text-[13px] font-medium text-text">
                        {tool.name}
                      </bdi>
                      <span className="text-[12px] text-muted">{tool.title}</span>
                    </div>,
                    <StatusBadge key="kind" status={kindStatus(tool.kind)}>
                      {t(`mcp.kind.${tool.kind}`)}
                    </StatusBadge>,
                    <bdi key="perm" dir="ltr" className="font-mono text-[12.5px] text-muted">
                      {tool.permission ?? t('mcp.anyAuthenticated')}
                    </bdi>,
                    <div key="access" className="flex flex-wrap gap-1">
                      <StatusBadge status={tool.allowed ? 'ok' : 'info'}>
                        {tool.allowed ? t('mcp.accessAllowed') : t('mcp.accessUnavailable')}
                      </StatusBadge>
                      {tool.featureDisabled ? (
                        <StatusBadge status="warn">{t('mcp.featureFlagOff')}</StatusBadge>
                      ) : null}
                    </div>,
                    <span key="desc" className="text-[13px] text-muted">
                      {tool.description}
                    </span>,
                  ],
                }))}
              />
            )}
          </Section>
        </>
      )}
    </div>
  );
}
