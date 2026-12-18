import type { ReactNode } from 'react';
import { AlertDialog, Dialog as RDialog } from 'radix-ui';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const overlay =
  'fixed inset-0 bg-[color-mix(in_srgb,var(--bg)_70%,transparent)] backdrop-blur-[1px]';
const panel =
  'fixed top-1/2 start-1/2 w-[min(32rem,calc(100vw-2rem))] max-h-[85vh] overflow-auto -translate-y-1/2 ltr:-translate-x-1/2 rtl:translate-x-1/2 rounded-[var(--radius-dialog)] bg-surface-2 border border-border p-6 shadow-xl';

/** Radix Dialog: focus is trapped and returned on close (WCAG 2.4.3). */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className={overlay} />
        <RDialog.Content
          className={panel}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <RDialog.Title className="text-[20px] font-semibold">{title}</RDialog.Title>
            <RDialog.Close
              aria-label={t('common.close')}
              className="inline-flex size-8 items-center justify-center rounded text-muted hover:text-text"
            >
              <X aria-hidden className="size-4" />
            </RDialog.Close>
          </div>
          {description ? (
            <RDialog.Description className="mb-4 text-muted">{description}</RDialog.Description>
          ) : null}
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

const sheet =
  'fixed inset-y-0 end-0 w-[min(30rem,100vw)] overflow-auto border-s border-border bg-surface-2 p-6 shadow-xl';

/** Side drawer (doc/06 §3: quick details = drawer). Opens from the `end` edge, so it mirrors in RTL. */
export function SideSheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className={overlay} />
        <RDialog.Content className={sheet} aria-describedby={undefined}>
          <div className="mb-4 flex items-start justify-between gap-4">
            <RDialog.Title className="text-[20px] font-semibold">{title}</RDialog.Title>
            <RDialog.Close
              aria-label={t('common.close')}
              className="inline-flex size-8 items-center justify-center rounded text-muted hover:text-text"
            >
              <X aria-hidden className="size-4" />
            </RDialog.Close>
          </div>
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** Destructive confirmation (doc/06 §3): states the consequence; the caller may require typing a name. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  actions,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={overlay} />
        <AlertDialog.Content className={panel}>
          <AlertDialog.Title className="mb-3 text-[20px] font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="mb-6 flex flex-col gap-2">{children}</div>
          </AlertDialog.Description>
          <div className="flex justify-end gap-2">{actions}</div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export { AlertDialog };
