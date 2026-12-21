import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';

const SHORTCUTS = [
  { keys: 'Ctrl+K / ⌘K', descKey: 'shortcuts.palette' },
  { keys: '?', descKey: 'shortcuts.open' },
  { keys: 'Esc', descKey: 'shortcuts.close' },
  { keys: '↑ / ↓', descKey: 'shortcuts.navigate' },
  { keys: 'Enter', descKey: 'shortcuts.select' },
] as const;

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** Keyboard shortcuts sheet opened with `?` or the top-bar button (P3-09, doc/06 §5). */
export function ShortcutsSheet() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (e.key === '?') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('shortcuts.title')}
        aria-keyshortcuts="?"
        title={t('shortcuts.title')}
        onClick={() => setOpen(true)}
      >
        <Keyboard aria-hidden className="size-5" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={t('shortcuts.title')}>
        <dl className="flex flex-col divide-y divide-border">
          {SHORTCUTS.map((s) => (
            <div key={s.descKey} className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-text">{t(s.descKey)}</dt>
              <dd>
                <kbd
                  dir="ltr"
                  className="inline-block rounded border border-border-strong bg-surface-2 px-2 py-0.5 font-mono text-[12px]"
                >
                  {s.keys}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </>
  );
}
