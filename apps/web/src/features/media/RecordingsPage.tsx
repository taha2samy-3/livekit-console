import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from '@tanstack/react-router';
import { Download, Lock, Play, Trash2, Unlock } from 'lucide-react';
import type { RecordingDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { AlertDialog, ConfirmDialog, Dialog } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useToast } from '../../components/ui/Toaster';
import { formatDateTime } from '../../lib/format';
import { useCan } from '../../lib/session';
import { SavedViewsBar } from '../phase3/SavedViewsBar';
import {
  useDeleteRecording,
  useLegalHold,
  useRecordingUrl,
  useRecordings,
  useStorageTargets,
} from './api';
import { PageHeader, Table, formatBytes, formatMs, input } from './ui';

/**
 * doc/06 §2.7 Recordings. Play and download fetch a 5-minute presigned link on click; both are
 * audited. Without a storage target the page explains how to turn recording on (IMP-029).
 */
export function RecordingsPage({ project, room }: { project: string; room: string }) {
  const { t, i18n } = useTranslation();
  const canDelete = useCan('recordings:delete');
  const canHold = useCan('project:settings');
  const targets = useStorageTargets(project);
  const q = useRecordings(project, room);
  const link = useRecordingUrl(project);
  const hold = useLegalHold(project);
  const del = useDeleteRecording(project);
  const toast = useToast();
  const [playing, setPlaying] = useState<{ rec: RecordingDto; url: string } | null>(null);
  const [deleting, setDeleting] = useState<RecordingDto | null>(null);
  const [filter, setFilter] = useState(room);
  const navigate = useNavigate();

  const play = (rec: RecordingDto) =>
    link.mutate(
      { id: rec.id, purpose: 'play' },
      { onSuccess: (r) => setPlaying({ rec, url: r.url }), onError: (e) => toast.error(e) },
    );
  const download = (rec: RecordingDto) =>
    link.mutate(
      { id: rec.id, purpose: 'download' },
      { onSuccess: (r) => window.location.assign(r.url), onError: (e) => toast.error(e) },
    );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('recordings.title')} />
      <SavedViewsBar
        project={project}
        scope="recordings"
        params={room ? { room } : {}}
        onApply={(p) =>
          void navigate({
            to: '/p/$project/recordings',
            params: { project },
            search: { room: p.room ?? '' },
            replace: true,
          })
        }
      />
      {targets.data?.length === 0 ? (
        <p
          role="note"
          className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-3"
        >
          {t('recordings.off')}{' '}
          {canHold ? (
            <Link to="/p/$project/storage" params={{ project }} className="text-accent underline">
              {t('recordings.addTarget')}
            </Link>
          ) : null}
        </p>
      ) : null}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void navigate({
            to: '/p/$project/recordings',
            params: { project },
            search: { room: filter.trim() },
            replace: true,
          });
        }}
      >
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {t('recordings.room')}
          <input
            className={input}
            dir="ltr"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <Button type="submit">{t('recordings.filter')}</Button>
      </form>

      {q.isPending ? (
        <Skeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t('recordings.emptyTitle')} body={t('recordings.emptyBody')} />
      ) : (
        <Table
          caption={t('recordings.title')}
          columns={[
            t('recordings.col.created'),
            t('recordings.col.room'),
            t('recordings.col.duration'),
            t('recordings.col.size'),
            t('recordings.col.expires'),
            t('common.actions'),
          ]}
          rows={q.data.map((r) => ({
            key: r.id,
            cells: [
              <time key="c" dateTime={r.createdAt}>
                {formatDateTime(r.createdAt, i18n.language)}
              </time>,
              r.room ? <bdi dir="ltr">{r.room}</bdi> : t('time.never'),
              <bdi key="d" dir="ltr">
                {formatMs(r.durationMs)}
              </bdi>,
              <bdi key="s" dir="ltr">
                {formatBytes(r.sizeBytes, i18n.language)}
              </bdi>,
              r.legalHold ? (
                <StatusBadge status="info">{t('recordings.onHold')}</StatusBadge>
              ) : r.expiresAt ? (
                <span key="e" className="flex flex-col gap-1">
                  <ExpiresBadge at={r.expiresAt} />
                  <time dateTime={r.expiresAt} className="text-[12px] text-muted">
                    {formatDateTime(r.expiresAt, i18n.language)}
                  </time>
                </span>
              ) : (
                t('time.never')
              ),
              <span key="a" className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  onClick={() => play(r)}
                  loading={
                    link.isPending &&
                    link.variables?.id === r.id &&
                    link.variables.purpose === 'play'
                  }
                >
                  <Play aria-hidden className="size-3.5" />
                  {t('recordings.play')}
                </Button>
                <Button size="sm" onClick={() => download(r)}>
                  <Download aria-hidden className="size-3.5" />
                  {t('recordings.download')}
                </Button>
                {canHold ? (
                  <Button
                    size="sm"
                    aria-pressed={r.legalHold}
                    onClick={() =>
                      hold.mutate(
                        { id: r.id, legalHold: !r.legalHold },
                        { onError: (e) => toast.error(e) },
                      )
                    }
                  >
                    {r.legalHold ? (
                      <Unlock aria-hidden className="size-3.5" />
                    ) : (
                      <Lock aria-hidden className="size-3.5" />
                    )}
                    {t(r.legalHold ? 'recordings.release' : 'recordings.hold')}
                  </Button>
                ) : null}
                {canDelete ? (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={r.legalHold}
                    onClick={() => setDeleting(r)}
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                    {t('recordings.delete')}
                  </Button>
                ) : null}
              </span>,
            ],
          }))}
        />
      )}

      <Dialog
        open={!!playing}
        onOpenChange={(o) => !o && setPlaying(null)}
        title={t('recordings.player')}
      >
        {playing ? (
          <video
            src={playing.url}
            controls
            autoPlay
            className="w-full rounded bg-black"
            aria-label={t('recordings.player')}
          >
            <track kind="captions" />
          </video>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('recordings.deleteTitle')}
        actions={
          <>
            <AlertDialog.Cancel asChild>
              <Button>{t('common.cancel')}</Button>
            </AlertDialog.Cancel>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                deleting &&
                del.mutate(deleting.id, {
                  onSuccess: () => {
                    toast.success(t('recordings.deleted'));
                    setDeleting(null);
                  },
                  onError: (e) => toast.error(e),
                })
              }
            >
              {t('recordings.delete')}
            </Button>
          </>
        }
      >
        <p>{t('recordings.deleteBody')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** "Expires in N days" (doc/06 §2.7): a warning within a week, so nobody is surprised. */
function ExpiresBadge({ at }: { at: string }) {
  const { t } = useTranslation();
  const days = Math.max(0, Math.ceil((new Date(at).getTime() - Date.now()) / 86_400_000));
  return (
    <StatusBadge status={days <= 7 ? 'warn' : 'info'}>
      {t('recordings.expiresIn', { days })}
    </StatusBadge>
  );
}
