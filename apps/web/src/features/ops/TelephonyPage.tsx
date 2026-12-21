import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PhoneCall, PhoneForwarded, Plus, Trash2, Stethoscope } from 'lucide-react';
import {
  DISPATCH_RULE_TYPES,
  TEST_CALL_STEPS,
  dispatchRuleInputSchema,
  inboundTrunkInputSchema,
  outboundCallSchema,
  outboundTrunkInputSchema,
  testCallSchema,
  transferSchema,
  type SipCallDto,
  type TestCallStep,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/Dialog';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge, type Status } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { SavedViewsBar } from '../phase3/SavedViewsBar';
import { Field, PageHeader, Table, input } from '../media/ui';
import {
  runTestCall,
  useCreateRule,
  useCreateTrunk,
  useDeleteRule,
  useDeleteTrunk,
  useOutboundCall,
  useSipCalls,
  useSipRules,
  useSipTrunks,
  useTransfer,
} from './api';
import { FormDialog, TabBar, splitList, type Values } from './ui';

type Tab = 'calls' | 'trunks' | 'rules' | 'test';
const str = (v: string | boolean | undefined) => (typeof v === 'string' ? v.trim() : '');
const opt = (v: string | boolean | undefined) => str(v) || undefined;

/** doc/06 §2.9 Telephony: calls, trunks, dispatch rules and the test-call wizard. */
export function TelephonyPage({ project }: { project: string }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('calls');
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('sip.title')} />
      <TabBar
        value={tab}
        onChange={setTab}
        label={t('sip.title')}
        tabs={(['calls', 'trunks', 'rules', 'test'] as const).map((v) => ({
          value: v,
          label: t(`sip.tabs.${v}`),
        }))}
      >
        {tab === 'calls' ? <Calls project={project} /> : null}
        {tab === 'trunks' ? <Trunks project={project} /> : null}
        {tab === 'rules' ? <Rules project={project} /> : null}
        {tab === 'test' ? <TestCall project={project} /> : null}
      </TabBar>
    </div>
  );
}

function Calls({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const canCall = useCan('sip:call');
  const [state, setState] = useState<'live' | 'ended'>('live');
  const q = useSipCalls(project, state);
  const trunks = useSipTrunks(project);
  const call = useOutboundCall(project);
  const transfer = useTransfer(project);
  const [dialing, setDialing] = useState(false);
  const [transferring, setTransferring] = useState<SipCallDto | null>(null);
  const outbound = (trunks.data ?? []).filter((x) => x.direction === 'outbound');

  return (
    <div className="flex flex-col gap-3">
      <SavedViewsBar
        project={project}
        scope="sip-calls"
        params={{ state }}
        onApply={(p) => setState(p.state === 'ended' ? 'ended' : 'live')}
      />
      <div className="flex flex-wrap items-center gap-2">
        {(['live', 'ended'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={state === s ? 'primary' : 'secondary'}
            aria-pressed={state === s}
            onClick={() => setState(s)}
          >
            {t(`sip.calls.${s}`)}
          </Button>
        ))}
        {canCall ? (
          <Button className="ms-auto" variant="primary" onClick={() => setDialing(true)}>
            <PhoneCall aria-hidden className="size-4" />
            {t('sip.calls.new')}
          </Button>
        ) : null}
      </div>
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('sip.calls.empty')} />
      ) : (
        <Table
          caption={t('sip.tabs.calls')}
          columns={[
            t('sip.calls.direction'),
            t('sip.calls.from'),
            t('sip.calls.to'),
            t('sip.calls.room'),
            t('sip.calls.status'),
            t('sip.calls.started'),
            ...(canCall && state === 'live' ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((c) => ({
            key: c.id,
            cells: [
              t(`sip.direction.${c.direction}`),
              <bdi key="f" dir="ltr">
                {c.from}
              </bdi>,
              <bdi key="t" dir="ltr">
                {c.to}
              </bdi>,
              <bdi key="r" dir="ltr">
                {c.room}
              </bdi>,
              <StatusBadge key="s" status={c.endedAt ? 'info' : 'live'}>
                {c.endedAt ? (c.endReason ?? t('sip.calls.ended')) : t('sip.calls.active')}
              </StatusBadge>,
              <time key="d" dateTime={c.startedAt} className="text-muted">
                {formatDateTime(c.startedAt, i18n.language)}
              </time>,
              ...(canCall && state === 'live'
                ? [
                    <Button key="x" size="sm" onClick={() => setTransferring(c)}>
                      <PhoneForwarded aria-hidden className="size-3.5" />
                      {t('sip.transfer.action')}
                    </Button>,
                  ]
                : []),
            ],
          }))}
        />
      )}
      {canCall ? (
        <FormDialog
          open={dialing}
          onOpenChange={setDialing}
          title={t('sip.calls.new')}
          submitLabel={t('sip.calls.dial')}
          pending={call.isPending}
          initial={{
            trunkId: outbound[0]?.id ?? '',
            number: '',
            room: '',
            agentName: '',
            wait: false,
          }}
          fields={[
            {
              key: 'trunkId',
              label: t('sip.calls.trunk'),
              kind: 'select',
              options: outbound.map((x) => ({ value: x.id, label: x.name })),
            },
            { key: 'number', label: t('sip.calls.number'), hint: t('sip.e164Hint'), ltr: true },
            { key: 'room', label: t('sip.calls.room'), ltr: true },
            { key: 'agentName', label: t('sip.agentOptional'), ltr: true },
            { key: 'wait', label: t('sip.calls.waitAnswer'), kind: 'checkbox' },
          ]}
          schema={outboundCallSchema}
          toBody={(v: Values) => ({
            trunkId: str(v['trunkId']),
            number: str(v['number']),
            room: str(v['room']),
            agentName: opt(v['agentName']),
            waitUntilAnswered: v['wait'] === true,
          })}
          onSubmit={(b) => call.mutateAsync(b)}
        >
          {outbound.length === 0 ? <p className="text-warn">{t('sip.calls.noOutbound')}</p> : null}
        </FormDialog>
      ) : null}
      {transferring ? (
        <FormDialog
          open
          onOpenChange={(o) => !o && setTransferring(null)}
          title={t('sip.transfer.title')}
          submitLabel={t('sip.transfer.action')}
          pending={transfer.isPending}
          initial={{ to: '' }}
          fields={[
            { key: 'to', label: t('sip.transfer.to'), hint: t('sip.transfer.hint'), ltr: true },
          ]}
          schema={transferSchema}
          toBody={(v: Values) => ({
            room: transferring.room ?? '',
            identity: transferring.participantIdentity ?? '',
            transferTo: str(v['to']),
          })}
          onSubmit={(b) => transfer.mutateAsync(b)}
        />
      ) : null}
    </div>
  );
}

function Trunks({ project }: { project: string }) {
  const { t } = useTranslation();
  const canWrite = useCan('sip:write');
  const q = useSipTrunks(project);
  const create = useCreateTrunk(project);
  const del = useDeleteTrunk(project);
  const toast = useToast();
  const [creating, setCreating] = useState<'inbound' | 'outbound' | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-3">
      {canWrite ? (
        <div className="flex gap-2">
          <Button onClick={() => setCreating('inbound')}>
            <Plus aria-hidden className="size-4" />
            {t('sip.trunks.newInbound')}
          </Button>
          <Button onClick={() => setCreating('outbound')}>
            <Plus aria-hidden className="size-4" />
            {t('sip.trunks.newOutbound')}
          </Button>
        </div>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('sip.trunks.empty')} body={t('sip.trunks.emptyBody')} />
      ) : (
        <Table
          caption={t('sip.tabs.trunks')}
          columns={[
            t('sip.trunks.name'),
            t('sip.calls.direction'),
            t('sip.trunks.numbers'),
            t('sip.trunks.auth'),
            ...(canWrite ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((x) => ({
            key: x.id,
            cells: [
              <span key="n" className="flex flex-col">
                <span className="font-medium">{x.name}</span>
                <IdText value={x.id} label={t('sip.trunks.id')} />
              </span>,
              t(`sip.direction.${x.direction}`),
              <bdi key="u" dir="ltr">
                {x.numbers.join(', ') || t('sip.trunks.anyNumber')}
              </bdi>,
              x.hasAuth ? t('sip.trunks.authSet') : t('sip.trunks.authNone'),
              ...(canWrite
                ? [
                    <Button key="d" size="sm" variant="danger" onClick={() => setDeleting(x.id)}>
                      <Trash2 aria-hidden className="size-3.5" />
                      {t('sip.delete')}
                    </Button>,
                  ]
                : []),
            ],
          }))}
        />
      )}
      {creating ? (
        <FormDialog
          open
          onOpenChange={(o) => !o && setCreating(null)}
          title={t(creating === 'inbound' ? 'sip.trunks.newInbound' : 'sip.trunks.newOutbound')}
          submitLabel={t('sip.create')}
          pending={create.isPending}
          initial={{
            name: '',
            numbers: '',
            address: '',
            allowed: '',
            transport: 'auto',
            user: '',
            pass: '',
          }}
          fields={[
            { key: 'name', label: t('sip.trunks.name') },
            {
              key: 'numbers',
              label: t('sip.trunks.numbers'),
              hint: t('sip.listHint'),
              kind: 'list',
              ltr: true,
            },
            ...(creating === 'outbound'
              ? [
                  {
                    key: 'address',
                    label: t('sip.trunks.address'),
                    hint: t('sip.trunks.addressHint'),
                    ltr: true,
                  },
                  {
                    key: 'transport',
                    label: t('sip.trunks.transport'),
                    kind: 'select' as const,
                    options: ['auto', 'udp', 'tcp', 'tls'].map((v) => ({
                      value: v,
                      label: v.toUpperCase(),
                    })),
                  },
                ]
              : [
                  {
                    key: 'allowed',
                    label: t('sip.trunks.allowed'),
                    hint: t('sip.listHint'),
                    kind: 'list' as const,
                    ltr: true,
                  },
                ]),
            { key: 'user', label: t('sip.trunks.username'), ltr: true },
            {
              key: 'pass',
              label: t('sip.trunks.password'),
              hint: t('sip.trunks.writeOnly'),
              kind: 'password',
              ltr: true,
            },
          ]}
          schema={creating === 'inbound' ? inboundTrunkInputSchema : outboundTrunkInputSchema}
          toBody={(v: Values) => ({
            name: str(v['name']),
            numbers: splitList(v['numbers']),
            ...(creating === 'outbound'
              ? { address: str(v['address']), transport: str(v['transport']) as 'auto' }
              : { allowedAddresses: splitList(v['allowed']) }),
            authUsername: opt(v['user']),
            authPassword: opt(v['pass']),
          })}
          onSubmit={(input) =>
            creating === 'inbound'
              ? create.mutateAsync({ kind: 'inbound', input })
              : create.mutateAsync({ kind: 'outbound', input: input as never })
          }
        />
      ) : null}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('sip.trunks.deleteTitle')}
        actions={
          <>
            <Button onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                del.mutate(deleting!, {
                  onSuccess: () => setDeleting(null),
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('sip.delete')}
            </Button>
          </>
        }
      >
        <p>{t('sip.trunks.deleteBody')}</p>
      </ConfirmDialog>
    </div>
  );
}

function Rules({ project }: { project: string }) {
  const { t } = useTranslation();
  const canWrite = useCan('sip:write');
  const q = useSipRules(project);
  const trunks = useSipTrunks(project);
  const create = useCreateRule(project);
  const del = useDeleteRule(project);
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const inbound = (trunks.data ?? []).filter((x) => x.direction === 'inbound');

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted">{t('sip.rules.prefixNote')}</p>
      {canWrite ? (
        <Button className="self-start" onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-4" />
          {t('sip.rules.new')}
        </Button>
      ) : null}
      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('sip.rules.empty')} />
      ) : (
        <Table
          caption={t('sip.tabs.rules')}
          columns={[
            t('sip.trunks.name'),
            t('sip.rules.type'),
            t('sip.rules.target'),
            t('sip.rules.agent'),
            ...(canWrite ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((r) => ({
            key: r.id,
            cells: [
              <span key="n" className="flex flex-col">
                <span className="font-medium">{r.name}</span>
                <IdText value={r.id} label={t('sip.rules.id')} />
              </span>,
              t(`sip.rules.types.${r.type}`),
              <bdi key="t" dir="ltr">
                {r.target}
              </bdi>,
              r.agentName ?? '',
              ...(canWrite
                ? [
                    <Button
                      key="d"
                      size="sm"
                      variant="danger"
                      onClick={() => del.mutate(r.id, { onError: (e) => toast.error(e) })}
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
        open={creating}
        onOpenChange={setCreating}
        title={t('sip.rules.new')}
        submitLabel={t('sip.create')}
        pending={create.isPending}
        initial={{
          name: '',
          type: 'individual',
          trunk: inbound[0]?.id ?? '',
          room: '',
          suffix: '',
          pin: '',
          agent: '',
          hide: false,
        }}
        fields={[
          { key: 'name', label: t('sip.trunks.name') },
          {
            key: 'type',
            label: t('sip.rules.type'),
            kind: 'select',
            options: DISPATCH_RULE_TYPES.map((v) => ({
              value: v,
              label: t(`sip.rules.types.${v}`),
            })),
          },
          {
            key: 'trunk',
            label: t('sip.rules.trunk'),
            kind: 'select',
            options: inbound.map((x) => ({ value: x.id, label: x.name })),
          },
          {
            key: 'room',
            label: t('sip.calls.room'),
            ltr: true,
            show: (v) => v['type'] === 'direct',
          },
          {
            key: 'suffix',
            label: t('sip.rules.suffix'),
            hint: t('sip.rules.suffixHint'),
            ltr: true,
            show: (v) => v['type'] !== 'direct',
          },
          { key: 'pin', label: t('sip.rules.pin'), ltr: true },
          { key: 'agent', label: t('sip.agentOptional'), ltr: true },
          { key: 'hide', label: t('sip.rules.hideNumber'), kind: 'checkbox' },
        ]}
        schema={dispatchRuleInputSchema}
        toBody={(v: Values) => ({
          name: str(v['name']),
          type: str(v['type']) as 'individual',
          trunkIds: str(v['trunk']) ? [str(v['trunk'])] : [],
          room: opt(v['room']),
          roomSuffix: str(v['suffix']),
          pin: opt(v['pin']),
          agentName: opt(v['agent']),
          hidePhoneNumber: v['hide'] === true,
        })}
        onSubmit={(b) => create.mutateAsync(b)}
      />
    </div>
  );
}

const STEP_STATUS: Record<TestCallStep['status'], Status> = {
  ok: 'ok',
  fail: 'error',
  skip: 'stale',
  wait: 'info',
};

/** D11: checks the configuration, then follows a real call to the number, step by step. */
function TestCall({ project }: { project: string }) {
  const { t } = useTranslation();
  const canCall = useCan('sip:call');
  const [number, setNumber] = useState('');
  const [steps, setSteps] = useState<Partial<Record<TestCallStep['step'], TestCallStep>>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const start = async () => {
    const body = { number: number.trim(), waitSeconds: 60 };
    if (!testCallSchema.safeParse(body).success) {
      setError(t('sip.e164Hint'));
      return;
    }
    setError(null);
    setSteps({});
    setRunning(true);
    abort.current = new AbortController();
    try {
      await runTestCall(
        project,
        body,
        (s) => setSteps((x) => ({ ...x, [s.step]: s })),
        abort.current.signal,
      );
    } catch (e) {
      if (!abort.current.signal.aborted) setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  if (!canCall) return <EmptyState title={t('sip.test.noPermission')} />;
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="text-muted">{t('sip.test.intro')}</p>
      <Field label={t('sip.test.number')} hint={t('sip.e164Hint')} error={error ?? undefined}>
        {(p) => (
          <input
            {...p}
            dir="ltr"
            className={input}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
        )}
      </Field>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void start()} loading={running} disabled={running}>
          <Stethoscope aria-hidden className="size-4" />
          {t('sip.test.start')}
        </Button>
        {running ? (
          <Button onClick={() => abort.current?.abort()}>{t('common.cancel')}</Button>
        ) : null}
      </div>
      <ol className="flex flex-col gap-2" aria-live="polite" aria-label={t('sip.test.steps')}>
        {TEST_CALL_STEPS.map((s) => {
          const st = steps[s];
          return (
            <li
              key={s}
              className="flex flex-wrap items-center gap-2 rounded border border-border bg-surface-1 px-3 py-2"
            >
              <span className="w-28 font-medium">{t(`sip.test.step.${s}`)}</span>
              {st ? (
                <StatusBadge status={STEP_STATUS[st.status]}>
                  {t(`sip.test.status.${st.status}`)}
                </StatusBadge>
              ) : (
                <span className="text-muted">{t('sip.test.pending')}</span>
              )}
              {st?.detail ? <span className="text-[13px] text-muted">{st.detail}</span> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
