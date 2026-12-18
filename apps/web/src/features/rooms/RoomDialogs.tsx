import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { roomNameSchema } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog, Dialog, AlertDialog } from '../../components/ui/Dialog';
import { useToast } from '../../components/ui/Toaster';
import { useCreateRoom, useEndRoom } from './api';

const input =
  'h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-3 text-text aria-[invalid=true]:border-error';

type Errors = Partial<Record<'name' | 'metadata', string>>;

/** doc/06 §2.2 "New room": the project prefix is shown read-only; it is added by the server (R6). */
export function NewRoomDialog({
  project,
  roomPrefix,
  open,
  onOpenChange,
}: {
  project: string;
  roomPrefix: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateRoom(project);
  const ids = { name: useId(), max: useId(), timeout: useId(), meta: useId(), summary: useId() };
  const [name, setName] = useState('');
  const [max, setMax] = useState('');
  const [timeout, setTimeoutValue] = useState('');
  const [metadata, setMetadata] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const validate = (): Errors => {
    const e: Errors = {};
    if (!name.trim()) e.name = t('newRoom.nameRequired');
    else if (!roomNameSchema.safeParse(name.trim()).success) e.name = t('newRoom.nameInvalid');
    if (metadata.trim()) {
      try {
        JSON.parse(metadata);
      } catch {
        e.metadata = t('newRoom.metadataInvalid');
      }
    }
    return e;
  };

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return;
    create.mutate(
      {
        name: name.trim(),
        ...(max ? { maxParticipants: Number(max) } : {}),
        ...(timeout ? { emptyTimeout: Number(timeout) } : {}),
        ...(metadata.trim() ? { metadata: metadata.trim() } : {}),
      },
      {
        onSuccess: (r) => {
          toast.success(t('newRoom.created', { name: r.name }));
          setName('');
          setMax('');
          setTimeoutValue('');
          setMetadata('');
          onOpenChange(false);
        },
        onError: (err) => toast.error(err),
      },
    );
  };

  const hasErrors = Object.keys(errors).length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('newRoom.title')}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {hasErrors ? (
          <p
            id={ids.summary}
            role="alert"
            className="rounded-[var(--radius-control)] bg-error-subtle p-2 text-error"
          >
            {t('newRoom.errorsSummary')}
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.name} className="font-medium">
            {t('newRoom.name')}
          </label>
          <input
            id={ids.name}
            className={input}
            dir="ltr"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!errors.name}
            aria-describedby={`${ids.name}-hint${errors.name ? ` ${ids.name}-err` : ''}`}
            autoComplete="off"
          />
          <p id={`${ids.name}-hint`} className="text-[12px] text-muted">
            {t('newRoom.nameHint')}{' '}
            {roomPrefix ? (
              <>
                {t('newRoom.prefix', { full: '' })}
                <bdi dir="ltr" className="font-mono">
                  {roomPrefix + (name.trim() || '…')}
                </bdi>
              </>
            ) : null}
          </p>
          {errors.name ? (
            <p id={`${ids.name}-err`} className="text-[13px] text-error">
              {errors.name}
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.max} className="font-medium">
              {t('newRoom.maxParticipants')}
            </label>
            <input
              id={ids.max}
              type="number"
              min={0}
              className={input}
              value={max}
              onChange={(e) => setMax(e.target.value)}
              aria-describedby={`${ids.max}-hint`}
            />
            <p id={`${ids.max}-hint`} className="text-[12px] text-muted">
              {t('newRoom.maxParticipantsHint')}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.timeout} className="font-medium">
              {t('newRoom.emptyTimeout')}
            </label>
            <input
              id={ids.timeout}
              type="number"
              min={0}
              className={input}
              value={timeout}
              onChange={(e) => setTimeoutValue(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.meta} className="font-medium">
            {t('newRoom.metadata')}
          </label>
          <textarea
            id={ids.meta}
            dir="ltr"
            rows={4}
            className={`${input} h-auto py-2 font-mono text-[13px]`}
            value={metadata}
            onChange={(e) => setMetadata(e.target.value)}
            aria-invalid={!!errors.metadata}
            aria-describedby={errors.metadata ? `${ids.meta}-err` : undefined}
          />
          {errors.metadata ? (
            <p id={`${ids.meta}-err`} className="text-[13px] text-error">
              {errors.metadata}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            {t('newRoom.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** doc/06 §2.3 "End room": states the consequence in numbers and requires typing the room name. */
export function EndRoomDialog({
  project,
  room,
  participants,
  recording,
  open,
  onOpenChange,
  onEnded,
}: {
  project: string;
  room: string;
  participants: number;
  recording: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onEnded?: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const end = useEndRoom(project);
  const [typed, setTyped] = useState('');
  const id = useId();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped('');
        onOpenChange(o);
      }}
      title={t('endRoom.title', { name: room })}
      actions={
        <>
          <AlertDialog.Cancel asChild>
            <Button>{t('common.cancel')}</Button>
          </AlertDialog.Cancel>
          <Button
            variant="danger"
            disabled={typed !== room}
            loading={end.isPending}
            onClick={() =>
              end.mutate(room, {
                onSuccess: () => {
                  toast.success(t('endRoom.ended', { name: room }));
                  onOpenChange(false);
                  setTyped('');
                  onEnded?.();
                },
                onError: (err) => toast.error(err),
              })
            }
          >
            {t('endRoom.confirm')}
          </Button>
        </>
      }
    >
      <p>{t('endRoom.body', { count: participants })}</p>
      {recording ? <p>{t('endRoom.recording')}</p> : null}
      <label htmlFor={id} className="mt-2 font-medium">
        {t('endRoom.confirmLabel')}
      </label>
      <input
        id={id}
        dir="ltr"
        className={input}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
      />
    </ConfirmDialog>
  );
}
