import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Toast } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, X, XCircle } from 'lucide-react';
import { ApiError } from '../../lib/api';

type Item = { id: number; kind: 'success' | 'error'; text: string; requestId?: string };
type Api = { success: (text: string) => void; error: (err: unknown, fallback?: string) => void };

const Ctx = createContext<Api | null>(null);

/** doc/06 §3: success toasts disappear; errors stay until dismissed and show the request id. */
export function Toaster({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<Item[]>([]);
  const push = useCallback(
    (i: Omit<Item, 'id'>) => setItems((s) => [...s, { ...i, id: Date.now() + Math.random() }]),
    [],
  );
  const api: Api = {
    success: (text) => push({ kind: 'success', text }),
    error: (err, fallback) => {
      const p = err instanceof ApiError ? err.problem : null;
      push({
        kind: 'error',
        text: p?.detail ?? p?.title ?? fallback ?? t('common.unknownError'),
        ...(p?.requestId ? { requestId: p.requestId } : {}),
      });
    },
  };
  const remove = (id: number) => setItems((s) => s.filter((x) => x.id !== id));
  return (
    <Ctx.Provider value={api}>
      <Toast.Provider swipeDirection="down">
        {children}
        {items.map((i) => (
          <Toast.Root
            key={i.id}
            type={i.kind === 'error' ? 'foreground' : 'background'}
            duration={i.kind === 'error' ? Infinity : 4000}
            onOpenChange={(o) => !o && remove(i.id)}
            className="flex items-start gap-3 rounded-[var(--radius-card)] border border-border bg-surface-3 p-3 shadow-lg"
          >
            {i.kind === 'error' ? (
              <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
            ) : (
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
            )}
            <div className="flex-1">
              <Toast.Description>{i.text}</Toast.Description>
              {i.requestId ? (
                <p className="text-[12px] text-muted">
                  {t('common.requestId', { id: '' })}
                  <bdi dir="ltr" className="font-mono">
                    {i.requestId}
                  </bdi>
                </p>
              ) : null}
            </div>
            <Toast.Close
              aria-label={t('common.dismiss')}
              className="inline-flex size-6 items-center justify-center rounded text-muted hover:text-text"
            >
              <X aria-hidden className="size-3.5" />
            </Toast.Close>
          </Toast.Root>
        ))}
        <Toast.Viewport className="fixed bottom-4 end-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 outline-none" />
      </Toast.Provider>
    </Ctx.Provider>
  );
}

export function useToast(): Api {
  const v = useContext(Ctx);
  if (!v) throw new Error('useToast outside <Toaster>');
  return v;
}
