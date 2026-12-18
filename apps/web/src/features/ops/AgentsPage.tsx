import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Plus, Trash2 } from 'lucide-react';
import { agentDefinitionInputSchema, createDispatchSchema } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime, formatRelative } from '../../lib/format';
import { useCan } from '../../lib/session';
import { PageHeader, Table } from '../media/ui';
import {
  useActiveAgents,
  useAgentDefinitions,
  useCreateDefinition,
  useCreateDispatch,
  useDeleteDefinition,
  useDeleteDispatch,
  useDispatches,
} from './api';
import { FormDialog, TabBar, type Values } from './ui';

type Tab = 'active' | 'dispatches' | 'definitions';
const str = (v: string | boolean | undefined) => (typeof v === 'string' ? v.trim() : '');

/** doc/06 §2.10 Agents: who is in rooms now, explicit dispatches, known agents and their health. */
export function AgentsPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('active');
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('agents.title')} />
      <TabBar
        value={tab}
        onChange={setTab}
        label={t('agents.title')}
        tabs={(['active', 'dispatches', 'definitions'] as const).map((v) => ({
          value: v,
          label: t(`agents.tabs.${v}`),
        }))}
      >
        {tab === 'active' ? <Active project={project} /> : null}
        {tab === 'dispatches' ? <Dispatches project={project} /> : null}
        {tab === 'definitions' ? <Definitions project={project} /> : null}
      </TabBar>
    </div>
  );
}

function Active({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const q = useActiveAgents(project);
  if (q.isPending) return <Skeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0)
    return <EmptyState title={t('agents.activeEmpty')} body={t('agents.activeEmptyBody')} />;
  return (
    <Table
      caption={t('agents.tabs.active')}
      columns={[t('agents.name'), t('agents.room'), t('agents.identity'), t('agents.since')]}
      rows={q.data.map((a) => ({
        key: `${a.room}/${a.identity}`,
        cells: [
          <span key="n" className="flex items-center gap-1.5">
            <Bot aria-hidden className="size-4 text-muted" />
            {a.agentName ?? a.name}
          </span>,
          <bdi key="r" dir="ltr">
            {a.room}
          </bdi>,
          <IdText key="i" value={a.identity} label={t('agents.identity')} />,
          a.joinedAt ? formatRelative(a.joinedAt, i18n.language) : '',
        ],
      }))}
    />
  );
}

function Dispatches({ project }: { project: string }) {
  const { t } = useTranslation();
  const can = useCan('agents:dispatch');
  const q = useDispatches(project);
  const create = useCreateDispatch(project);
  const del = useDeleteDispatch(project);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {can ? (
        <Button className="self-start" variant="primary" onClick={() => setOpen(true)}>
          <Plus aria-hidden className="size-4" />
          {t('agents.dispatch')}
        </Button>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('agents.dispatchesEmpty')} />
      ) : (
        <Table
          caption={t('agents.tabs.dispatches')}
          columns={[
            t('agents.name'),
            t('agents.room'),
            t('agents.jobs'),
            ...(can ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((d) => ({
            key: d.id,
            cells: [
              d.agentName,
              <bdi key="r" dir="ltr">
                {d.room}
              </bdi>,
              d.jobs,
              ...(can
                ? [
                    <Button
                      key="x"
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        del.mutate({ id: d.id, room: d.room }, { onError: (e) => toast.error(e) })
                      }
                    >
                      <Trash2 aria-hidden className="size-3.5" />
                      {t('agents.cancelDispatch')}
                    </Button>,
                  ]
                : []),
            ],
          }))}
        />
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t('agents.dispatch')}
        submitLabel={t('agents.dispatch')}
        pending={create.isPending}
        initial={{ room: '', agentName: '', metadata: '' }}
        fields={[
          { key: 'room', label: t('agents.room'), ltr: true },
          { key: 'agentName', label: t('agents.name'), ltr: true },
          {
            key: 'metadata',
            label: t('agents.metadata'),
            hint: t('agents.metadataHint'),
            kind: 'textarea',
            ltr: true,
          },
        ]}
        schema={createDispatchSchema}
        toBody={(v: Values) => ({
          room: str(v['room']),
          agentName: str(v['agentName']),
          ...(str(v['metadata']) ? { metadata: str(v['metadata']) } : {}),
        })}
        onSubmit={(b) => create.mutateAsync(b)}
      />
    </div>
  );
}

function Definitions({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const can = useCan('project:settings');
  const q = useAgentDefinitions(project);
  const create = useCreateDefinition(project);
  const del = useDeleteDefinition(project);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {can ? (
        <Button className="self-start" onClick={() => setOpen(true)}>
          <Plus aria-hidden className="size-4" />
          {t('agents.addDefinition')}
        </Button>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('agents.definitionsEmpty')} body={t('agents.definitionsEmptyBody')} />
      ) : (
        <Table
          caption={t('agents.tabs.definitions')}
          columns={[
            t('agents.name'),
            t('agents.description'),
            t('agents.health'),
            ...(can ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((d) => ({
            key: d.id,
            cells: [
              d.agentName,
              d.description,
              d.healthUrl ? (
                <span key="h" className="flex flex-col gap-1">
                  <StatusBadge
                    status={d.health.ok === null ? 'info' : d.health.ok ? 'ok' : 'error'}
                  >
                    {t(
                      d.health.ok === null
                        ? 'agents.healthUnknown'
                        : d.health.ok
                          ? 'agents.healthy'
                          : 'agents.unhealthy',
                    )}
                  </StatusBadge>
                  {d.health.checkedAt ? (
                    <span className="text-[12px] text-muted">
                      {formatDateTime(d.health.checkedAt, i18n.language)}
                      {d.health.error ? ` · ${d.health.error}` : ''}
                    </span>
                  ) : null}
                </span>
              ) : (
                <span key="h" className="text-muted">
                  {t('agents.noHealthUrl')}
                </span>
              ),
              ...(can
                ? [
                    <Button
                      key="x"
                      size="sm"
                      variant="danger"
                      onClick={() => del.mutate(d.id, { onError: (e) => toast.error(e) })}
                    >
                      <Trash2 aria-hidden className="size-3.5" />
                      {t('sip.delete')}
                    </Button>,
                  ]
                : []),
            ],
          }))}
        />
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t('agents.addDefinition')}
        submitLabel={t('sip.create')}
        pending={create.isPending}
        initial={{ agentName: '', description: '', healthUrl: '' }}
        fields={[
          { key: 'agentName', label: t('agents.name'), ltr: true },
          { key: 'description', label: t('agents.description') },
          {
            key: 'healthUrl',
            label: t('agents.healthUrl'),
            hint: t('agents.healthUrlHint'),
            ltr: true,
          },
        ]}
        schema={agentDefinitionInputSchema}
        toBody={(v: Values) => ({
          agentName: str(v['agentName']),
          description: str(v['description']),
          ...(str(v['healthUrl']) ? { healthUrl: str(v['healthUrl']) } : {}),
        })}
        onSubmit={(b) => create.mutateAsync(b)}
      />
    </div>
  );
}
