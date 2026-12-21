import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ParticipantDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { SideSheet } from '../../components/ui/Dialog';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { useFeatures, useMoveParticipant, usePerformRpc } from '../phase3/api';
import { useUpdateParticipant } from './api';
import {
  buildUpdate,
  SOURCES,
  toForm,
  type FormErrors,
  type ParticipantForm,
  type Source,
} from './participantEdit';

const input =
  'h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-3 text-text aria-[invalid=true]:border-error';
const area = `${input} h-auto py-2 font-mono text-[13px]`;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** doc/06 §2.3 Participant drawer: details for everyone, editing only with `participants:write`. */
export function ParticipantDrawer({
  project,
  room,
  p,
  onClose,
}: {
  project: string;
  room: string;
  /** `null` = closed. */
  p: ParticipantDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SideSheet
      open={p !== null}
      onOpenChange={(o) => !o && onClose()}
      title={p ? p.name || p.identity : t('participant.drawer')}
    >
      {/* Keyed by sid: switching participant resets the form, a background refetch does not. */}
      {p ? <DrawerBody key={p.sid} project={project} room={room} p={p} /> : null}
    </SideSheet>
  );
}

function DrawerBody({ project, room, p }: { project: string; room: string; p: ParticipantDto }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const canWrite = useCan('participants:write');
  const update = useUpdateParticipant(project, room);
  const ids = { name: useId(), meta: useId(), attrs: useId() };
  const [form, setForm] = useState<ParticipantForm>(() => toForm(p));
  const [errors, setErrors] = useState<FormErrors>({});
  const set = (patch: Partial<ParticipantForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = buildUpdate(form, p);
    if (r === null) return;
    if ('errors' in r) return setErrors(r.errors);
    setErrors({});
    update.mutate(
      { identity: p.identity, input: r.input },
      {
        onSuccess: () => toast.success(t('participant.saved', { name: p.name || p.identity })),
        onError: (err) => toast.error(err),
      },
    );
  };

  const toggleSource = (s: Source, on: boolean) =>
    set({ sources: on ? [...form.sources, s] : form.sources.filter((x) => x !== s) });

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Field label={t('participant.identity')}>
          <IdText value={p.identity} label={t('participant.identity')} />
        </Field>
        <Field label={t('participant.sid')}>
          <IdText value={p.sid} label={t('participant.sid')} />
        </Field>
        <Field label={t('room.col.kind')}>{t(`kind.${p.kind}`)}</Field>
        <Field label={t('participant.state')}>{p.state}</Field>
        <Field label={t('room.col.joined')}>
          {p.joinedAt ? formatDateTime(p.joinedAt, i18n.language) : t('time.never')}
        </Field>
        <Field label={t('participant.region')}>
          {p.region ? <bdi dir="ltr">{p.region}</bdi> : t('participant.none')}
        </Field>
      </dl>

      <section aria-labelledby={`${ids.name}-tracks`}>
        <h3 id={`${ids.name}-tracks`} className="mb-2 font-semibold">
          {t('room.col.tracks')}
        </h3>
        {p.tracks.length === 0 ? (
          <p className="text-muted">{t('participant.noTracks')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {p.tracks.map((tr) => (
              <li
                key={tr.sid}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-3 py-2"
              >
                <span className="font-medium">
                  {t(`track.${tr.source}`, { defaultValue: tr.source })}
                </span>
                <bdi dir="ltr" className="font-mono text-[12px] text-muted">
                  {tr.mimeType || tr.type}
                </bdi>
                {tr.width > 0 ? (
                  <bdi dir="ltr" className="text-[12px] text-muted">
                    {t('participant.resolution', { width: tr.width, height: tr.height })}
                  </bdi>
                ) : null}
                {tr.simulcast ? (
                  <StatusBadge status="info">{t('participant.simulcast')}</StatusBadge>
                ) : null}
                {tr.muted ? (
                  <StatusBadge status="warn">{t('participant.muted')}</StatusBadge>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canWrite ? (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.name} className="font-medium">
              {t('participant.name')}
            </label>
            <input
              id={ids.name}
              className={input}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">{t('participant.permissions')}</legend>
            {(['canSubscribe', 'canPublish', 'canPublishData'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form[k]}
                  onChange={(e) => set({ [k]: e.target.checked })}
                />
                {t(`participant.perm.${k}`)}
              </label>
            ))}
          </fieldset>

          <fieldset className="flex flex-col gap-2" disabled={!form.canPublish}>
            <legend className="mb-1 font-medium">{t('participant.sources')}</legend>
            <p className="text-[12px] text-muted">{t('participant.sourcesHint')}</p>
            {SOURCES.map((s) => (
              <label key={s} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.sources.includes(s)}
                  onChange={(e) => toggleSource(s, e.target.checked)}
                />
                {t(`track.${s}`)}
              </label>
            ))}
          </fieldset>

          <div className="flex flex-col gap-1">
            <label htmlFor={ids.meta} className="font-medium">
              {t('participant.metadata')}
            </label>
            <textarea
              id={ids.meta}
              dir="ltr"
              rows={3}
              className={area}
              value={form.metadata}
              onChange={(e) => set({ metadata: e.target.value })}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={ids.attrs} className="font-medium">
              {t('participant.attributes')}
            </label>
            <textarea
              id={ids.attrs}
              dir="ltr"
              rows={4}
              className={area}
              value={form.attributes}
              onChange={(e) => set({ attributes: e.target.value })}
              aria-invalid={!!errors.attributes}
              aria-describedby={errors.attributes ? `${ids.attrs}-err` : `${ids.attrs}-hint`}
            />
            <p id={`${ids.attrs}-hint`} className="text-[12px] text-muted">
              {t('participant.attributesHint')}
            </p>
            {errors.attributes ? (
              <p id={`${ids.attrs}-err`} role="alert" className="text-[13px] text-error">
                {t(`participant.attributesError.${errors.attributes}`)}
              </p>
            ) : null}
          </div>

          <div className="flex justify-end">
            <Button type="submit" variant="primary" loading={update.isPending}>
              {t('participant.save')}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="flex flex-col gap-3">
          <Field label={t('participant.metadata')}>
            {p.metadata ? (
              <pre dir="ltr" className="overflow-auto font-mono text-[13px]">
                {p.metadata}
              </pre>
            ) : (
              t('participant.none')
            )}
          </Field>
          <Field label={t('participant.attributes')}>
            {Object.keys(p.attributes).length ? (
              <pre dir="ltr" className="overflow-auto font-mono text-[13px]">
                {JSON.stringify(p.attributes, null, 2)}
              </pre>
            ) : (
              t('participant.none')
            )}
          </Field>
        </dl>
      )}
      {canWrite ? (
        <AdvancedParticipantActions project={project} room={room} identity={p.identity} />
      ) : null}
    </div>
  );
}

/** P3-08: Move / Forward and RPC, shown only when enabled by server feature flags. */
function AdvancedParticipantActions({
  project,
  room,
  identity,
}: {
  project: string;
  room: string;
  identity: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const features = useFeatures();
  const move = useMoveParticipant(project, room);
  const rpc = usePerformRpc(project, room);
  const [dest, setDest] = useState('');
  const [mode, setMode] = useState<'move' | 'forward'>('move');
  const [method, setMethod] = useState('');
  const [payload, setPayload] = useState('');
  const [rpcResult, setRpcResult] = useState<string | null>(null);
  const ids = { dest: useId(), mode: useId(), method: useId(), payload: useId() };

  const showMove = features.data?.participantMove === true;
  const showRpc = features.data?.participantRpc === true;
  if (!showMove && !showRpc) return null;

  return (
    <div className="flex flex-col gap-5 border-t border-border pt-4">
      {showMove ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dest.trim()) return;
            move.mutate(
              { identity, destinationRoom: dest.trim(), mode },
              {
                onSuccess: () => {
                  toast.success(
                    t(mode === 'move' ? 'participant.moved' : 'participant.forwarded', {
                      room: dest.trim(),
                    }),
                  );
                  setDest('');
                },
                onError: (err) => toast.error(err),
              },
            );
          }}
        >
          <h3 className="font-semibold">{t('participant.moveTitle')}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.dest} className="text-[12px] text-muted">
                {t('participant.destRoom')}
              </label>
              <input
                id={ids.dest}
                dir="ltr"
                className={input}
                value={dest}
                onChange={(e) => setDest(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.mode} className="text-[12px] text-muted">
                {t('participant.moveMode')}
              </label>
              <select
                id={ids.mode}
                className={input}
                value={mode}
                onChange={(e) => setMode(e.target.value as 'move' | 'forward')}
              >
                <option value="move">{t('participant.modeMove')}</option>
                <option value="forward">{t('participant.modeForward')}</option>
              </select>
            </div>
          </div>
          <Button
            type="submit"
            className="self-start"
            loading={move.isPending}
            disabled={!dest.trim()}
          >
            {t(mode === 'move' ? 'participant.modeMove' : 'participant.modeForward')}
          </Button>
        </form>
      ) : null}

      {showRpc ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!method.trim()) return;
            setRpcResult(null);
            rpc.mutate(
              { identity, method: method.trim(), payload, responseTimeoutMs: 10_000 },
              {
                onSuccess: (r) => setRpcResult(r.payload),
                onError: (err) => toast.error(err),
              },
            );
          }}
        >
          <h3 className="font-semibold">{t('participant.rpcTitle')}</h3>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.method} className="text-[12px] text-muted">
              {t('participant.rpcMethod')}
            </label>
            <input
              id={ids.method}
              dir="ltr"
              className={input}
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.payload} className="text-[12px] text-muted">
              {t('participant.rpcPayload')}
            </label>
            <textarea
              id={ids.payload}
              dir="ltr"
              rows={2}
              className={area}
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            className="self-start"
            loading={rpc.isPending}
            disabled={!method.trim()}
          >
            {t('participant.rpcSend')}
          </Button>
          {rpcResult !== null ? (
            <pre
              dir="ltr"
              role="status"
              className="overflow-auto rounded border border-border bg-surface-2 p-2 font-mono text-[12px]"
            >
              {rpcResult}
            </pre>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
