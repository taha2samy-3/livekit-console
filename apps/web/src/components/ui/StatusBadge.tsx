import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  Clock,
  Info,
  XCircle,
  type LucideIcon,
} from 'lucide-react';

export type Status = 'live' | 'recording' | 'ok' | 'warn' | 'error' | 'info' | 'stale';

/** doc/07 §2.4: a status is always icon + text + colour, never colour alone. */
const STYLE: Record<Status, { icon: LucideIcon | null; cls: string }> = {
  live: { icon: null, cls: 'text-live bg-live-subtle' },
  recording: { icon: CircleDot, cls: 'text-error bg-error-subtle' },
  ok: { icon: CheckCircle2, cls: 'text-ok bg-ok-subtle' },
  warn: { icon: AlertTriangle, cls: 'text-warn bg-warn-subtle' },
  error: { icon: XCircle, cls: 'text-error bg-error-subtle' },
  info: { icon: Info, cls: 'text-info bg-info-subtle' },
  stale: { icon: Clock, cls: 'text-warn bg-warn-subtle' },
};

export function StatusBadge({ status, children }: { status: Status; children: ReactNode }) {
  const { icon: Icon, cls } = STYLE[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium border border-current/20 ${cls}`}
    >
      {Icon ? (
        <Icon aria-hidden className="size-3.5" />
      ) : (
        <span aria-hidden className="size-2 rounded-full bg-current motion-safe:animate-pulse" />
      )}
      {children}
    </span>
  );
}
