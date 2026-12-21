import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Save } from 'lucide-react';
import type { McpPlatformSettings } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { IdText } from '../../components/ui/IdText';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { Section } from '../ops/ui';
import { usePlatformMcp, useSavePlatformMcp } from './api';

/** Platform → MCP runtime kill switches (doc/10 §5). */
export function PlatformMcpSection({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const q = usePlatformMcp(enabled);
  const save = useSavePlatformMcp();
  const toast = useToast();
  const [v, setV] = useState<McpPlatformSettings | null>(null);

  useEffect(() => {
    if (q.data) setV(q.data.settings);
  }, [q.data]);

  if (!enabled) return null;
  if (q.isPending || !v) return <Skeleton rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  const effectiveEnabled = q.data.env.enabled && v.enabled;
  const effectiveWrite = effectiveEnabled && q.data.env.writeEnabled && v.writeEnabled;

  return (
    <Section title={t('platform.mcp.title')}>
      <div className="flex flex-wrap gap-2">
        <StatusBadge status={effectiveEnabled ? 'ok' : 'warn'}>
          {effectiveEnabled ? t('platform.mcp.active') : t('platform.mcp.off')}
        </StatusBadge>
        <StatusBadge status={effectiveWrite ? 'ok' : 'info'}>
          {effectiveWrite ? t('platform.mcp.writesActive') : t('platform.mcp.writesOff')}
        </StatusBadge>
      </div>
      {!q.data.env.enabled ? (
        <p role="note" className="text-[13px] text-muted">
          {t('platform.mcp.envDisabled')}
        </p>
      ) : null}
      <dl className="grid gap-2 text-[13px] sm:grid-cols-2">
        <div>
          <dt className="text-muted">{t('platform.mcp.endpoint')}</dt>
          <dd>
            <IdText value={q.data.endpoint} label={t('platform.mcp.endpoint')} />
          </dd>
        </div>
        <div>
          <dt className="text-muted">{t('platform.mcp.metadata')}</dt>
          <dd>
            <IdText value={q.data.resourceMetadata} label={t('platform.mcp.metadata')} />
          </dd>
        </div>
      </dl>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={v.enabled}
          disabled={!q.data.env.enabled}
          onChange={(e) => setV({ ...v, enabled: e.target.checked })}
        />
        {t('platform.mcp.allow')}
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={v.writeEnabled}
          disabled={!q.data.env.writeEnabled || !v.enabled}
          onChange={(e) => setV({ ...v, writeEnabled: e.target.checked })}
        />
        {t('platform.mcp.allowWrite')}
      </label>
      <Button
        variant="primary"
        className="self-start"
        loading={save.isPending}
        onClick={() =>
          save.mutate(v, {
            onSuccess: () => toast.success(t('settings.saved')),
            onError: (e) => toast.error(e),
          })
        }
      >
        <Save aria-hidden className="size-4" />
        {t('settings.save')}
      </Button>
    </Section>
  );
}
