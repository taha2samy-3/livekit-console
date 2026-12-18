import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { Tooltip } from 'radix-ui';

/** doc/06 §3: IDs are monospace, LTR, truncated with the full value in a tooltip, with a copy button. */
export function IdText({ value, label, max = 24 }: { value: string; label: string; max?: number }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const short = value.length > max ? `${value.slice(0, max - 1)}…` : value;
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <span className="inline-flex items-center gap-1">
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <bdi dir="ltr" className="font-mono text-[13px]" tabIndex={value === short ? -1 : 0}>
            {short}
          </bdi>
        </Tooltip.Trigger>
        {value !== short ? (
          <Tooltip.Portal>
            <Tooltip.Content
              className="rounded-[var(--radius-control)] bg-surface-3 border border-border px-2 py-1 font-mono text-[12px] shadow"
              dir="ltr"
            >
              {value}
            </Tooltip.Content>
          </Tooltip.Portal>
        ) : null}
      </Tooltip.Root>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? t('common.copied') : t('common.copy', { what: label })}
        className="inline-flex size-6 items-center justify-center rounded text-muted hover:text-text"
      >
        {copied ? (
          <Check aria-hidden className="size-3.5" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? t('common.copied') : ''}
      </span>
    </span>
  );
}
