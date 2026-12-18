import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { createTokenSchema, type TokenDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { IdText } from '../../components/ui/IdText';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan, useMe } from '../../lib/session';
import { useCreateToken } from './api';
import { Field, PageHeader, SecretOnce, input } from './ui';
import { Link } from '@tanstack/react-router';

/** The token's claims, for checking grants (the signature is not verified here). */
export function decodeJwt(token: string): unknown {
  try {
    const part = token.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
}

const GRANTS = ['canPublish', 'canSubscribe', 'canPublishData', 'hidden'] as const;

/**
 * doc/06 §2.11 Token generator. The identity defaults to you; another identity needs project
 * admin rights (the server checks). The token is shown once and is not stored or audited.
 */
export function TokensPage({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const isAdmin = useCan('project:settings');
  const toast = useToast();
  const create = useCreateToken(project);
  const [room, setRoom] = useState('');
  const [identity, setIdentity] = useState(me.sub);
  const [name, setName] = useState('');
  const [ttl, setTtl] = useState('3600');
  const [grants, setGrants] = useState({
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    hidden: false,
  });
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<TokenDto | null>(null);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const body = {
      room: room.trim(),
      identity: identity.trim(),
      ttlSeconds: Number(ttl),
      grants,
      ...(name.trim() ? { name: name.trim() } : {}),
    };
    const r = createTokenSchema.safeParse(body);
    if (!r.success) {
      setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), true])));
      return;
    }
    setErrors({});
    create.mutate(body, { onSuccess: setResult, onError: (e) => toast.error(e) });
  };
  const err = (k: string) => (errors[k] ? t('tokens.fieldInvalid') : undefined);

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t('tokens.title')} />
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label={t('tokens.room')} error={err('room')}>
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
          label={t('tokens.identity')}
          hint={isAdmin ? t('tokens.identityAdminHint') : t('tokens.identityHint')}
          error={err('identity')}
        >
          {(p) => (
            <input
              {...p}
              className={input}
              dir="ltr"
              value={identity}
              readOnly={!isAdmin}
              onChange={(e) => setIdentity(e.target.value)}
            />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t('tokens.name')}>
            {(p) => (
              <input
                {...p}
                className={input}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('tokens.ttl')} hint={t('tokens.ttlHint')} error={err('ttlSeconds')}>
            {(p) => (
              <input
                {...p}
                type="number"
                min={60}
                className={input}
                value={ttl}
                onChange={(e) => setTtl(e.target.value)}
              />
            )}
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-4 rounded-[var(--radius-control)] border border-border p-3">
          <legend className="px-1 font-medium">{t('tokens.grants')}</legend>
          {GRANTS.map((g) => (
            <label key={g} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={grants[g]}
                onChange={(e) => setGrants((p) => ({ ...p, [g]: e.target.checked }))}
              />
              {t(`tokens.grant.${g}`)}
            </label>
          ))}
        </fieldset>
        <Button type="submit" variant="primary" className="self-start" loading={create.isPending}>
          {t('tokens.generate')}
        </Button>
      </form>

      {result ? (
        <section
          aria-labelledby="token-h"
          className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
        >
          <h2 id="token-h" className="font-semibold">
            {t('tokens.result')}
          </h2>
          <SecretOnce label={t('tokens.token')} value={result.token} />
          <div className="flex flex-col gap-1">
            <span className="font-medium">{t('tokens.serverUrl')}</span>
            <IdText value={result.url} label={t('tokens.serverUrl')} max={60} />
          </div>
          <p className="text-muted">
            {t('tokens.expires', { at: formatDateTime(result.expiresAt, i18n.language) })}
          </p>
          <details className="rounded border border-border p-3">
            <summary className="cursor-pointer font-medium">{t('tokens.decoded')}</summary>
            <pre dir="ltr" className="mt-2 overflow-auto text-[12px]">
              {JSON.stringify(decodeJwt(result.token), null, 2)}
            </pre>
          </details>
          <Link
            to="/p/$project/playground"
            params={{ project }}
            search={{ room: room.trim() }}
            className="self-start text-accent underline"
          >
            {t('tokens.openPlayground')}
          </Link>
        </section>
      ) : null}
    </div>
  );
}
