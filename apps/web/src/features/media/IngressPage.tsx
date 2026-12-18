import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  INGRESS_TYPES,
  createIngressSchema,
  type IngressCreatedDto,
  type IngressDto,
  type IngressType,
} from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { AlertDialog, ConfirmDialog, Dialog } from '../../components/ui/Dialog';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge, type Status } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { useCreateIngress, useDeleteIngress, useIngress, useRotateIngress } from './api';
import { Field, PageHeader, SecretOnce, Table, input } from './ui';

const STATUS: Record<string, Status> = {
  ENDPOINT_PUBLISHING: 'live',
  ENDPOINT_BUFFERING: 'info',
  ENDPOINT_INACTIVE: 'info',
  ENDPOINT_COMPLETE: 'ok',
  ENDPOINT_ERROR: 'error',
  MISSING: 'warn',
};

/** doc/06 §2.8 Ingress: RTMP / WHIP / URL into a room; the stream key is shown once. */
export function IngressPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const canWrite = useCan('ingress:write');
  const q = useIngress(project);
  const rotate = useRotateIngress(project);
  const del = useDeleteIngress(project);
  const toast = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [secret, setSecret] = useState<IngressCreatedDto | null>(null);
  const [rotating, setRotating] = useState<IngressDto | null>(null);
  const [deleting, setDeleting] = useState<IngressDto | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('ingress.title')}>
        {canWrite ? (
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden className="size-4" />
            {t('ingress.create')}
          </Button>
        ) : null}
      </PageHeader>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('ingress.emptyTitle')} body={t('ingress.emptyBody')} />
      ) : (
        <Table
          caption={t('ingress.title')}
          columns={[
            t('ingress.col.name'),
            t('ingress.col.type'),
            t('ingress.col.room'),
            t('ingress.col.url'),
            t('ingress.col.status'),
            t('ingress.col.created'),
            ...(canWrite ? [t('common.actions')] : []),
          ]}
          rows={q.data.map((i) => ({
            key: i.ingressId,
            cells: [
              <span key="n" className="flex flex-col">
                <span className="font-medium">{i.name}</span>
                <IdText value={i.ingressId} label={t('ingress.id')} />
              </span>,
              t(`ingress.types.${i.type}`),
              <bdi key="r" dir="ltr">
                {i.room}
              </bdi>,
              i.url ? <IdText key="u" value={i.url} label={t('ingress.col.url')} max={36} /> : null,
              <span key="s" className="flex flex-col gap-1">
                <StatusBadge status={STATUS[i.status] ?? 'info'}>
                  {t(`ingress.status.${i.status}`, { defaultValue: i.status })}
                </StatusBadge>
                {i.error ? <span className="text-[12px] text-error">{i.error}</span> : null}
              </span>,
              <time key="c" dateTime={i.createdAt} className="text-muted">
                {formatDateTime(i.createdAt, i18n.language)}
              </time>,
              ...(canWrite
                ? [
                    <span key="a" className="flex gap-1">
                      {i.type !== 'url' ? (
                        <Button size="sm" onClick={() => setRotating(i)}>
                          <RefreshCw aria-hidden className="size-3.5" />
                          {t('ingress.rotate')}
                        </Button>
                      ) : null}
                      <Button size="sm" variant="danger" onClick={() => setDeleting(i)}>
                        <Trash2 aria-hidden className="size-3.5" />
                        {t('ingress.delete')}
                      </Button>
                    </span>,
                  ]
                : []),
            ],
          }))}
        />
      )}

      {canWrite ? (
        <CreateIngressDialog
          project={project}
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={setSecret}
        />
      ) : null}

      <Dialog
        open={!!secret}
        onOpenChange={(o) => !o && setSecret(null)}
        title={t('ingress.createdTitle')}
      >
        {secret ? (
          <div className="flex flex-col gap-4">
            {secret.url ? (
              <div className="flex flex-col gap-1">
                <span className="font-medium">{t('ingress.serverUrl')}</span>
                <IdText value={secret.url} label={t('ingress.serverUrl')} max={60} />
              </div>
            ) : null}
            {secret.streamKey ? (
              <SecretOnce label={t('ingress.streamKey')} value={secret.streamKey} />
            ) : null}
            <Button variant="primary" className="self-end" onClick={() => setSecret(null)}>
              {t('ingress.done')}
            </Button>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={!!rotating}
        onOpenChange={(o) => !o && setRotating(null)}
        title={t('ingress.rotateTitle')}
        actions={
          <>
            <AlertDialog.Cancel asChild>
              <Button>{t('common.cancel')}</Button>
            </AlertDialog.Cancel>
            <Button
              variant="danger"
              loading={rotate.isPending}
              onClick={() =>
                rotating &&
                rotate.mutate(rotating.ingressId, {
                  onSuccess: (r) => {
                    setRotating(null);
                    setSecret(r);
                  },
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('ingress.rotate')}
            </Button>
          </>
        }
      >
        <p>{t('ingress.rotateBody')}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('ingress.deleteTitle', { name: deleting?.name ?? '' })}
        actions={
          <>
            <AlertDialog.Cancel asChild>
              <Button>{t('common.cancel')}</Button>
            </AlertDialog.Cancel>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                deleting &&
                del.mutate(deleting.ingressId, {
                  onSuccess: () => {
                    toast.success(t('ingress.deleted'));
                    setDeleting(null);
                  },
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('ingress.delete')}
            </Button>
          </>
        }
      >
        <p>{t('ingress.deleteBody')}</p>
      </ConfirmDialog>
    </div>
  );
}

function CreateIngressDialog({
  project,
  open,
  onOpenChange,
  onCreated,
}: {
  project: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (r: IngressCreatedDto) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateIngress(project);
  const [type, setType] = useState<IngressType>('rtmp');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [identity, setIdentity] = useState('');
  const [url, setUrl] = useState('');
  const [errors, setErrors] = useState<Record<string, boolean>>({});

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const body = {
      type,
      name: name.trim(),
      room: room.trim(),
      participantIdentity: identity.trim() || `ingress-${name.trim()}`,
      ...(type === 'url' ? { url: url.trim() } : {}),
    };
    const r = createIngressSchema.safeParse(body);
    if (!r.success) {
      setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), true])));
      return;
    }
    setErrors({});
    create.mutate(body, {
      onSuccess: (res) => {
        onOpenChange(false);
        setName('');
        setRoom('');
        setIdentity('');
        setUrl('');
        onCreated(res);
      },
      onError: (e) => toast.error(e),
    });
  };
  const err = (k: string) => (errors[k] ? t('ingress.fieldInvalid') : undefined);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('ingress.createTitle')}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label={t('ingress.col.type')}>
          {(p) => (
            <select
              {...p}
              className={input}
              value={type}
              onChange={(e) => setType(e.target.value as IngressType)}
            >
              {INGRESS_TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`ingress.types.${x}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('ingress.col.name')} error={err('name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('ingress.col.room')} error={err('room')}>
          {(p) => (
            <input
              {...p}
              className={input}
              dir="ltr"
              value={room}
              onChange={(e) => setRoom(e.target.value)}
            />
          )}
        </Field>
        <Field
          label={t('ingress.identity')}
          hint={t('ingress.identityHint')}
          error={err('participantIdentity')}
        >
          {(p) => (
            <input
              {...p}
              className={input}
              dir="ltr"
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
            />
          )}
        </Field>
        {type === 'url' ? (
          <Field
            label={t('ingress.sourceUrl')}
            hint={t('ingress.sourceUrlHint')}
            error={err('url')}
          >
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            {t('ingress.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
