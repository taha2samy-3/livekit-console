import { useTranslation } from 'react-i18next';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useNow, type LiveState } from '../../lib/live';

/** doc/06 §3: "● Live" or "⚠ Stale" when no update for 30 s. Polite announcement, not every tick. */
export function LiveIndicator({ state, updatedAt }: { state: LiveState; updatedAt: number }) {
  const { t } = useTranslation();
  const now = useNow(5000);
  const age = Math.floor((now - updatedAt) / 1000);
  if (state === 'connecting')
    return <StatusBadge status="info">{t('live.connecting')}</StatusBadge>;
  if (updatedAt && age > 30)
    return <StatusBadge status="stale">{t('live.stale', { seconds: age })}</StatusBadge>;
  return <StatusBadge status="live">{t('live.live')}</StatusBadge>;
}
