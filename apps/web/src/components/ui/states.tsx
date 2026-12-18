import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertOctagon, Inbox } from 'lucide-react';
import { ApiError } from '../../lib/api';
import { Button } from './Button';

/** doc/06 §3: skeletons, not spinners, for loading lists. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2 py-2">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className="h-10 rounded-[var(--radius-control)] bg-surface-3 border border-border motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-center">
      <Inbox aria-hidden className="size-8 text-muted" />
      <p className="text-[16px] font-medium">{title}</p>
      {body ? <p className="text-muted">{body}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  const problem = error instanceof ApiError ? error.problem : null;
  return (
    <div role="alert" className="flex flex-col items-center gap-2 py-12 text-center">
      <AlertOctagon aria-hidden className="size-8 text-error" />
      <p className="text-[16px] font-medium">{problem?.title ?? t('common.unknownError')}</p>
      {problem?.detail ? <p className="text-muted">{problem.detail}</p> : null}
      {problem?.requestId ? (
        <p className="text-muted text-[12px]">
          {t('common.requestId', { id: '' })}
          <bdi dir="ltr" className="font-mono">
            {problem.requestId}
          </bdi>
        </p>
      ) : null}
      {onRetry ? (
        <Button onClick={onRetry} variant="secondary">
          {t('common.retry')}
        </Button>
      ) : null}
    </div>
  );
}
