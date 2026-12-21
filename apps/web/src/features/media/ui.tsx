import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, KeyRound } from 'lucide-react';
import { icuLocale } from '../../i18n';

export const input =
  'h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-1 px-3 text-text aria-[invalid=true]:border-error';

/** Label + control + optional hint, wired with ids (WCAG 1.3.1 / 3.3.2). */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | undefined;
  children: (props: {
    id: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children({
        id,
        ...(described ? { 'aria-describedby': described } : {}),
        ...(error ? { 'aria-invalid': true } : {}),
      })}
      {hint ? (
        <p id={`${id}-hint`} className="text-[12px] text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-err`} className="text-[13px] text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
      <div className="flex flex-col gap-0.5">
        <h1 className="text-[20px] font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-[13px] text-muted">{description}</p> : null}
      </div>
      {children ? <span className="flex flex-wrap items-center gap-2">{children}</span> : null}
    </div>
  );
}

/** A plain table with a caption for screen readers. Cells are passed per row. */
export function Table({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: string[];
  rows: Array<{ key: string; cells: ReactNode[] }>;
}) {
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border bg-surface-1">
      <table className="w-full border-collapse text-start text-[13.5px]">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-surface-2">
          <tr className="border-b border-border text-[12px] text-muted">
            {columns.map((c) => (
              <th key={c} scope="col" className="px-3.5 py-2.5 text-start font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.key}
              className="border-b border-border align-top transition-colors duration-100 last:border-b-0 hover:bg-surface-2"
            >
              {r.cells.map((c, i) => (
                <td key={i} className="px-3.5 py-2.5">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A secret shown once (stream key, token): warning, read-only field and copy (doc/06 §2.8). */
export function SecretOnce({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="flex items-center gap-1.5 font-medium">
        <KeyRound aria-hidden className="size-4" />
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          dir="ltr"
          value={value}
          className={`${input} font-mono text-[13px]`}
          onFocus={(e) => e.currentTarget.select()}
          aria-describedby={`${id}-warn`}
        />
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? t('common.copied') : t('common.copy', { what: label })}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded border border-border-strong text-muted hover:text-text"
        >
          {copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
        </button>
      </div>
      <p id={`${id}-warn`} role="note" className="text-[12px] text-warn">
        {t('media.shownOnce')}
      </p>
      <span className="sr-only" aria-live="polite">
        {copied ? t('common.copied') : ''}
      </span>
    </div>
  );
}

export const formatBytes = (n: number | null, lang: string) => {
  if (n === null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${new Intl.NumberFormat(icuLocale(lang), { maximumFractionDigits: 1 }).format(v)} ${units[u]}`;
};

export const formatMs = (ms: number | null) => {
  if (ms === null) return '';
  const s = Math.round(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0
    ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
    : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
};
