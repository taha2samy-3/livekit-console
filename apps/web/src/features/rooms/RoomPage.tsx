import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { DropdownMenu, Tabs } from 'radix-ui';
import {
  ArrowLeft,
  Bot,
  Mic,
  MicOff,
  Monitor,
  MoreHorizontal,
  Phone,
  User,
  Video,
  VideoOff,
  type LucideIcon,
} from 'lucide-react';
import type { ParticipantDto, TrackDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { IdText } from '../../components/ui/IdText';
import { ConfirmDialog, AlertDialog } from '../../components/ui/Dialog';
import { ParticipantDrawer } from './ParticipantDrawer';
import { useToast } from '../../components/ui/Toaster';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useNow, useProjectEvents } from '../../lib/live';
import { formatDateTime, formatDuration, formatRelative } from '../../lib/format';
import { useMuteTrack, useParticipants, useRemoveParticipant, useRoom } from './api';
import { EndRoomDialog } from './RoomDialogs';
import { LiveIndicator } from './LiveIndicator';
import { StartEgressDialog } from '../media/EgressPage';
import { CircleDot } from 'lucide-react';

export type RoomTab = 'participants' | 'metadata';

const KIND_ICON: Record<string, LucideIcon> = { agent: Bot, sip: Phone };

function trackIcon(t: TrackDto): LucideIcon {
  if (t.source === 'microphone') return t.muted ? MicOff : Mic;
  if (t.source === 'camera') return t.muted ? VideoOff : Video;
  return Monitor;
}

function TrackButton({
  project,
  room,
  p,
  track,
}: {
  project: string;
  room: string;
  p: ParticipantDto;
  track: TrackDto;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const canWrite = useCan('participants:write');
  const mute = useMuteTrack(project, room);
  const Icon = trackIcon(track);
  const source = t(
    `track.${['camera', 'microphone', 'screen_share', 'screen_share_audio'].includes(track.source) ? track.source : 'unknown'}`,
  );
  const state = t(track.muted ? 'track.muted' : 'track.on', { source });
  if (!canWrite) {
    return (
      <span
        className={`inline-flex size-7 items-center justify-center ${track.muted ? 'text-muted' : 'text-text'}`}
        title={state}
        aria-label={state}
        role="img"
      >
        <Icon aria-hidden className="size-4" />
      </span>
    );
  }
  const name = p.name || p.identity;
  return (
    <Button
      size="icon"
      variant="ghost"
      loading={mute.isPending}
      aria-pressed={track.muted}
      aria-label={`${state}: ${t(track.muted ? 'track.unmute' : 'track.mute', { source })}`}
      title={t(track.muted ? 'track.unmute' : 'track.mute', { source })}
      onClick={() =>
        mute.mutate(
          { identity: p.identity, trackSid: track.sid, muted: !track.muted },
          {
            onSuccess: (r) =>
              toast.success(
                t(r.muted ? 'track.mutedToast' : 'track.unmutedToast', { source, name }),
              ),
            onError: (e) => toast.error(e),
          },
        )
      }
    >
      {mute.isPending ? null : (
        <Icon aria-hidden className={`size-4 ${track.muted ? 'text-muted' : ''}`} />
      )}
    </Button>
  );
}

function ParticipantRow({
  project,
  room,
  p,
  now,
  onOpen,
}: {
  project: string;
  room: string;
  p: ParticipantDto;
  now: number;
  onOpen: (p: ParticipantDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const canWrite = useCan('participants:write');
  const remove = useRemoveParticipant(project, room);
  const [confirm, setConfirm] = useState(false);
  const KindIcon = KIND_ICON[p.kind] ?? User;
  const name = p.name || p.identity;
  return (
    <tr className="border-b border-border last:border-b-0">
      <td className="px-3 py-2">
        <div className="flex flex-col">
          <button
            type="button"
            onClick={() => onOpen(p)}
            aria-label={t('participant.details', { name })}
            className="w-fit rounded font-medium text-accent underline-offset-4 hover:underline"
          >
            {name}
          </button>
          <IdText value={p.identity} label={t('participant.identity')} />
        </div>
      </td>
      <td className="px-3 py-2">
        <span className="inline-flex items-center gap-1.5">
          <KindIcon aria-hidden className="size-4 text-muted" />
          {t(`kind.${p.kind}`)}
        </span>
      </td>
      <td className="px-3 py-2">
        <span className="flex gap-1">
          {p.tracks
            .filter((tr) => tr.type !== 'data')
            .map((tr) => (
              <TrackButton key={tr.sid} project={project} room={room} p={p} track={tr} />
            ))}
        </span>
      </td>
      <td className="px-3 py-2 text-muted">
        {p.joinedAt ? (
          <time dateTime={p.joinedAt} title={formatDateTime(p.joinedAt, i18n.language)}>
            {formatRelative(p.joinedAt, i18n.language, now)}
          </time>
        ) : (
          t('time.never')
        )}
      </td>
      <td className="px-3 py-2 text-end">
        {canWrite ? (
          <>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button variant="ghost" size="icon" aria-label={t('participant.menu', { name })}>
                  <MoreHorizontal aria-hidden className="size-4" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  className="z-50 min-w-44 rounded-[var(--radius-card)] border border-border bg-surface-3 p-1 shadow-lg"
                >
                  <DropdownMenu.Item
                    className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-error outline-none data-[highlighted]:bg-accent-subtle"
                    onSelect={() => setConfirm(true)}
                  >
                    {t('participant.remove')}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <ConfirmDialog
              open={confirm}
              onOpenChange={setConfirm}
              title={t('participant.removeTitle', { name })}
              actions={
                <>
                  <AlertDialog.Cancel asChild>
                    <Button>{t('common.cancel')}</Button>
                  </AlertDialog.Cancel>
                  <Button
                    variant="danger"
                    loading={remove.isPending}
                    onClick={() =>
                      remove.mutate(p.identity, {
                        onSuccess: () => {
                          toast.success(t('participant.removed', { name }));
                          setConfirm(false);
                        },
                        onError: (e) => toast.error(e),
                      })
                    }
                  >
                    {t('participant.remove')}
                  </Button>
                </>
              }
            >
              <p>{t('participant.removeBody')}</p>
            </ConfirmDialog>
          </>
        ) : null}
      </td>
    </tr>
  );
}

/** doc/06 §2.3 Room detail. The tab lives in the URL (?tab=). */
export function RoomPage({ project, room, tab }: { project: string; room: string; tab: RoomTab }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const live = useProjectEvents(project);
  const info = useRoom(project, room);
  const participants = useParticipants(project, room);
  const canEnd = useCan('rooms:write');
  const canRecord = useCan('egress:write');
  const [recording, setRecording] = useState(false);
  const now = useNow(1000);
  const [ending, setEnding] = useState(false);
  // The drawer follows the live list: it shows the latest data and closes when they leave.
  const [openSid, setOpenSid] = useState<string | null>(null);
  const openP = participants.data?.find((x) => x.sid === openSid) ?? null;

  const back = (
    <Link
      to="/p/$project/rooms"
      params={{ project }}
      className="inline-flex items-center gap-1 text-accent underline-offset-4 hover:underline"
    >
      <ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
      {t('room.back')}
    </Link>
  );

  if (info.isError && info.error instanceof ApiError && info.error.status === 404) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <EmptyState title={t('room.notFound')} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {back}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold">
          <bdi dir="ltr">{room}</bdi>
        </h1>
        <LiveIndicator state={live} updatedAt={participants.dataUpdatedAt} />
        {info.data?.createdAt ? (
          <span className="tabular-nums text-muted" dir="ltr">
            {formatDuration(info.data.createdAt, now)}
          </span>
        ) : null}
        {info.data ? (
          <span className="text-muted">
            {t('rooms.participantsCount', {
              count: participants.data?.length ?? info.data.numParticipants,
            })}
          </span>
        ) : null}
        {info.data?.activeRecording ? (
          <StatusBadge status="recording">{t('rooms.recording')}</StatusBadge>
        ) : null}
        {canRecord && info.data ? (
          <Button className="ms-auto" onClick={() => setRecording(true)}>
            <CircleDot aria-hidden className="size-4" />
            {t('egress.start')}
          </Button>
        ) : null}
        {canEnd && info.data ? (
          <Button
            variant="danger"
            className={canRecord ? '' : 'ms-auto'}
            onClick={() => setEnding(true)}
          >
            {t('rooms.end')}
          </Button>
        ) : null}
      </div>

      <Tabs.Root
        value={tab}
        onValueChange={(v) =>
          void navigate({
            to: '/p/$project/rooms/$room',
            params: { project, room },
            search: { tab: v as RoomTab },
            replace: true,
          })
        }
      >
        <Tabs.List className="flex gap-1 border-b border-border">
          {(['participants', 'metadata'] as const).map((v) => (
            <Tabs.Trigger
              key={v}
              value={v}
              className="-mb-px border-b-2 border-transparent px-3 py-2 text-muted data-[state=active]:border-accent data-[state=active]:font-medium data-[state=active]:text-text"
            >
              {t(`room.tabs.${v}`)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="participants" className="pt-4">
          {participants.isPending ? (
            <Skeleton rows={3} />
          ) : participants.isError ? (
            <ErrorState error={participants.error} onRetry={() => void participants.refetch()} />
          ) : participants.data.length === 0 ? (
            <EmptyState title={t('room.participantsEmpty')} />
          ) : (
            <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border bg-surface-1">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="border-b border-border text-[12px] text-muted">
                    <th scope="col" className="px-3 py-2 text-start font-medium">
                      {t('room.col.participant')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">
                      {t('room.col.kind')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">
                      {t('room.col.tracks')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">
                      {t('room.col.joined')}
                    </th>
                    <th scope="col" className="px-3 py-2">
                      <span className="sr-only">{t('common.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {participants.data.map((p) => (
                    <ParticipantRow
                      key={p.sid}
                      project={project}
                      room={room}
                      p={p}
                      now={now}
                      onOpen={(x) => setOpenSid(x.sid)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Tabs.Content>
        <Tabs.Content value="metadata" className="pt-4">
          {info.data?.metadata ? (
            <pre
              dir="ltr"
              className="overflow-auto rounded-[var(--radius-card)] border border-border bg-surface-1 p-3 font-mono text-[13px]"
            >
              {prettyJson(info.data.metadata)}
            </pre>
          ) : (
            <EmptyState title={t('room.metadataEmpty')} />
          )}
        </Tabs.Content>
      </Tabs.Root>

      <ParticipantDrawer project={project} room={room} p={openP} onClose={() => setOpenSid(null)} />

      {canRecord && recording ? (
        <StartEgressDialog project={project} open onOpenChange={setRecording} room={room} />
      ) : null}
      {info.data ? (
        <EndRoomDialog
          project={project}
          room={room}
          participants={participants.data?.length ?? info.data.numParticipants}
          recording={info.data.activeRecording}
          open={ending}
          onOpenChange={setEnding}
          onEnded={() => void navigate({ to: '/p/$project/rooms', params: { project } })}
        />
      ) : null}
    </div>
  );
}

function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}
