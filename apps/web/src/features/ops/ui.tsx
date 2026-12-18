import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs } from 'radix-ui';
import type { z } from 'zod';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useToast } from '../../components/ui/Toaster';
import { Field, input } from '../media/ui';

export type FieldSpec = {
  key: string;
  label: string;
  hint?: string;
  kind?: 'text' | 'number' | 'select' | 'checkbox' | 'list' | 'textarea' | 'password';
  options?: Array<{ value: string; label: string }>;
  /** Identifiers, numbers and URLs are LTR in both languages. */
  ltr?: boolean;
  show?: (v: Values) => boolean;
};
export type Values = Record<string, string | boolean>;

/** Comma or newline separated → trimmed list (numbers, addresses). */
export const splitList = (v: string | boolean | undefined) =>
  typeof v === 'string'
    ? v
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

/**
 * A dialog form from a field list. `toBody` maps the raw values to the request; the shared zod
 * schema validates it before sending, and its issues mark the fields (WCAG 3.3.1).
 */
export function FormDialog<T>({
  open,
  onOpenChange,
  title,
  submitLabel,
  fields,
  initial,
  schema,
  toBody,
  onSubmit,
  pending,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  submitLabel: string;
  fields: FieldSpec[];
  initial: Values;
  schema?: z.ZodType;
  toBody: (v: Values) => T;
  onSubmit: (body: T) => Promise<unknown>;
  pending: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [values, setValues] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: string, v: string | boolean) => setValues((s) => ({ ...s, [k]: v }));
  // Defaults can depend on data that loads after mount (e.g. the first trunk): take them on open.
  const initialKey = JSON.stringify(initial);
  useEffect(() => {
    if (open) setValues(JSON.parse(initialKey) as Values);
  }, [open, initialKey]);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const body = toBody(values);
    if (schema) {
      const r = schema.safeParse(body);
      if (!r.success) {
        setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message])));
        return;
      }
    }
    setErrors({});
    try {
      await onSubmit(body);
      setValues(initial);
      onOpenChange(false);
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {children}
        {fields
          .filter((f) => !f.show || f.show(values))
          .map((f) => {
            const err = errors[f.key] ? t('ops.fieldInvalid') : undefined;
            if (f.kind === 'checkbox')
              return (
                <label key={f.key} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={values[f.key] === true}
                    onChange={(e) => set(f.key, e.target.checked)}
                  />
                  {f.label}
                </label>
              );
            return (
              <Field key={f.key} label={f.label} {...(f.hint ? { hint: f.hint } : {})} error={err}>
                {(p) =>
                  f.kind === 'select' ? (
                    <select
                      {...p}
                      className={input}
                      value={String(values[f.key] ?? '')}
                      onChange={(e) => set(f.key, e.target.value)}
                    >
                      {f.options?.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : f.kind === 'list' || f.kind === 'textarea' ? (
                    <textarea
                      {...p}
                      dir={f.ltr ? 'ltr' : undefined}
                      rows={3}
                      className={`${input} h-auto py-2`}
                      value={String(values[f.key] ?? '')}
                      onChange={(e) => set(f.key, e.target.value)}
                    />
                  ) : (
                    <input
                      {...p}
                      type={
                        f.kind === 'number' ? 'number' : f.kind === 'password' ? 'password' : 'text'
                      }
                      autoComplete={f.kind === 'password' ? 'new-password' : 'off'}
                      dir={f.ltr ? 'ltr' : undefined}
                      className={input}
                      value={String(values[f.key] ?? '')}
                      onChange={(e) => set(f.key, e.target.value)}
                    />
                  )
                }
              </Field>
            );
          })}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={pending}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Radix tabs with the Console's look; the content is rendered by the caller per value. */
export function TabBar<V extends string>({
  value,
  onChange,
  tabs,
  label,
  children,
}: {
  value: V;
  onChange: (v: V) => void;
  tabs: Array<{ value: V; label: string }>;
  label: string;
  children: ReactNode;
}) {
  return (
    <Tabs.Root value={value} onValueChange={(v) => onChange(v as V)}>
      <Tabs.List aria-label={label} className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((x) => (
          <Tabs.Trigger
            key={x.value}
            value={x.value}
            className="-mb-px border-b-2 border-transparent px-3 py-2 text-muted data-[state=active]:border-accent data-[state=active]:font-medium data-[state=active]:text-text"
          >
            {x.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value={value} className="pt-4">
        {children}
      </Tabs.Content>
    </Tabs.Root>
  );
}

/** A section card with a heading (settings pages). */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 p-4">
      <h2 className="text-[16px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}
