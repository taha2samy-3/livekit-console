import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import { storageTargetInputSchema, type StorageTargetDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { AlertDialog, ConfirmDialog, Dialog } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import {
  useCreateStorageTarget,
  useDeleteStorageTarget,
  useStorageTargets,
  useTestStorageTarget,
} from './api';
import { Field, PageHeader, Table, input } from './ui';

/**
 * P2-01 Storage targets (project:settings). Optional: without one, recording is off (IMP-029).
 * Keys are never entered here, only the name of the Secret that holds them (R5).
 */
export function StoragePage({ project }: { project: string }) {
  const { t } = useTranslation();
  const q = useStorageTargets(project);
  const test = useTestStorageTarget(project);
  const del = useDeleteStorageTarget(project);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Record<string, { ok: boolean; error?: string }>>({});
  const [deleting, setDeleting] = useState<StorageTargetDto | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('storage.title')}>
        <Button variant="primary" onClick={() => setOpen(true)}>
          <Plus aria-hidden className="size-4" />
          {t('storage.add')}
        </Button>
      </PageHeader>
      <p className="text-muted">{t('storage.intro')}</p>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('storage.emptyTitle')} body={t('storage.emptyBody')} />
      ) : (
        <Table
          caption={t('storage.title')}
          columns={[
            t('storage.name'),
            t('storage.bucket'),
            t('storage.endpoint'),
            t('storage.credentialsRef'),
            t('storage.test'),
            t('common.actions'),
          ]}
          rows={q.data.map((s) => ({
            key: s.id,
            cells: [
              <span key="n" className="font-medium">
                {s.name}
              </span>,
              <bdi key="b" dir="ltr" className="font-mono text-[13px]">
                {s.bucket}
                {s.pathPrefix ? `/${s.pathPrefix}` : ''}
              </bdi>,
              <bdi key="e" dir="ltr" className="text-[13px]">
                {s.endpoint ?? t('storage.aws', { region: s.region || '-' })}
              </bdi>,
              <bdi key="c" dir="ltr" className="font-mono text-[13px]">
                {s.credentialsRef}
              </bdi>,
              results[s.id] ? (
                <span key="r" className="flex flex-col gap-1">
                  <StatusBadge status={results[s.id]!.ok ? 'ok' : 'error'}>
                    {t(results[s.id]!.ok ? 'storage.testOk' : 'storage.testFailed')}
                  </StatusBadge>
                  {results[s.id]!.error ? (
                    <span className="text-[12px] text-error">{results[s.id]!.error}</span>
                  ) : null}
                </span>
              ) : null,
              <span key="a" className="flex gap-1">
                <Button
                  size="sm"
                  loading={test.isPending && test.variables === s.id}
                  onClick={() =>
                    test.mutate(s.id, {
                      onSuccess: (r) => setResults((prev) => ({ ...prev, [s.id]: r })),
                      onError: (e) => toast.error(e),
                    })
                  }
                >
                  <FlaskConical aria-hidden className="size-3.5" />
                  {t('storage.test')}
                </Button>
                <Button size="sm" variant="danger" onClick={() => setDeleting(s)}>
                  <Trash2 aria-hidden className="size-3.5" />
                  {t('storage.delete')}
                </Button>
              </span>,
            ],
          }))}
        />
      )}

      <NewTargetDialog project={project} open={open} onOpenChange={setOpen} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('storage.deleteTitle', { name: deleting?.name ?? '' })}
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
                del.mutate(deleting.id, {
                  onSuccess: () => setDeleting(null),
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('storage.delete')}
            </Button>
          </>
        }
      >
        <p>{t('storage.deleteBody')}</p>
      </ConfirmDialog>
    </div>
  );
}

function NewTargetDialog({
  project,
  open,
  onOpenChange,
}: {
  project: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const create = useCreateStorageTarget(project);
  const empty = {
    name: '',
    bucket: '',
    region: '',
    endpoint: '',
    pathPrefix: '',
    credentialsRef: '',
    forcePathStyle: false,
  };
  const [f, setF] = useState(empty);
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const set = (patch: Partial<typeof f>) => setF((p) => ({ ...p, ...patch }));
  const err = (k: string) => (errors[k] ? t('storage.fieldInvalid') : undefined);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const body = {
      name: f.name,
      bucket: f.bucket,
      region: f.region,
      pathPrefix: f.pathPrefix,
      credentialsRef: f.credentialsRef.trim(),
      forcePathStyle: f.forcePathStyle,
      ...(f.endpoint.trim() ? { endpoint: f.endpoint.trim() } : {}),
    };
    const r = storageTargetInputSchema.safeParse(body);
    if (!r.success) {
      setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), true])));
      return;
    }
    setErrors({});
    create.mutate(body, {
      onSuccess: () => {
        setF(empty);
        onOpenChange(false);
      },
      onError: (e) => toast.error(e),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('storage.add')}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label={t('storage.name')} error={err('name')}>
          {(p) => (
            <input
              {...p}
              className={input}
              value={f.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t('storage.bucket')} error={err('bucket')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={f.bucket}
                onChange={(e) => set({ bucket: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('storage.region')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={f.region}
                onChange={(e) => set({ region: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field
          label={t('storage.endpoint')}
          hint={t('storage.endpointHint')}
          error={err('endpoint')}
        >
          {(p) => (
            <input
              {...p}
              className={input}
              dir="ltr"
              value={f.endpoint}
              onChange={(e) => set({ endpoint: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={f.forcePathStyle}
            onChange={(e) => set({ forcePathStyle: e.target.checked })}
          />
          {t('storage.pathStyle')}
        </label>
        <Field label={t('storage.prefix')} hint={t('storage.prefixHint')} error={err('pathPrefix')}>
          {(p) => (
            <input
              {...p}
              className={input}
              dir="ltr"
              value={f.pathPrefix}
              onChange={(e) => set({ pathPrefix: e.target.value })}
            />
          )}
        </Field>
        <Field
          label={t('storage.credentialsRef')}
          hint={t('storage.credentialsRefHint')}
          error={err('credentialsRef')}
        >
          {(p) => (
            <input
              {...p}
              className={`${input} font-mono`}
              dir="ltr"
              value={f.credentialsRef}
              onChange={(e) => set({ credentialsRef: e.target.value.toUpperCase() })}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            {t('storage.add')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
