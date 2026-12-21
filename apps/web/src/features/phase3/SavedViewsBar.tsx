import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { BookmarkPlus, X } from 'lucide-react';
import type { SavedViewScope } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useToast } from '../../components/ui/Toaster';
import { Field, input } from '../media/ui';
import { useDeleteListView, useListViews, useSaveListView } from './api';

/**
 * Reusable saved-filter bar for list pages (P3-09, doc/06 §5).
 * Saves the current URL search params under a name shared inside the project.
 */
export function SavedViewsBar({
  project,
  scope,
  params,
  onApply,
}: {
  project: string;
  scope: Exclude<SavedViewScope, 'events'>;
  params: Record<string, string>;
  onApply: (params: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const q = useListViews(project, scope);
  const save = useSaveListView(project, scope);
  const del = useDeleteListView(project, scope);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    save.mutate(
      { name: trimmed, params },
      {
        onSuccess: () => {
          toast.success(t('views.saved'));
          setName('');
          setOpen(false);
        },
        onError: (err) => toast.error(err),
      },
    );
  };

  return (
    <div role="region" aria-label={t('views.label')} className="flex flex-wrap items-center gap-2">
      {q.data?.map((v) => (
        <span
          key={v.id}
          className="inline-flex items-center rounded-full border border-border bg-surface-1 text-[13px]"
        >
          <button
            type="button"
            onClick={() => onApply(v.params)}
            className="rounded-s-full px-3 py-1 hover:bg-accent-subtle"
          >
            {v.name}
          </button>
          <button
            type="button"
            aria-label={t('views.delete', { name: v.name })}
            onClick={() =>
              del.mutate(v.id, {
                onSuccess: () => toast.success(t('views.deleted')),
                onError: (err) => toast.error(err),
              })
            }
            className="inline-flex items-center rounded-e-full border-s border-border px-1.5 py-1 text-muted hover:bg-accent-subtle hover:text-text"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </span>
      ))}
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <BookmarkPlus aria-hidden className="size-4" />
        {t('views.save')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={t('views.saveTitle')}>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label={t('views.name')}>
            {(p) => (
              <input
                {...p}
                className={input}
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
            <Button
              type="submit"
              variant="primary"
              loading={save.isPending}
              disabled={!name.trim()}
            >
              {t('views.save')}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
