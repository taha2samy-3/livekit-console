import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { DropdownMenu } from 'radix-ui';
import { MoreHorizontal, Plus, Search } from 'lucide-react';
import type { RoomDto } from '@lkc/shared';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/states';
import { useCan, useProjectSummary } from '../../lib/session';
import { useNow, useProjectEvents } from '../../lib/live';
import { formatDateTime, formatDuration, formatRelative } from '../../lib/format';
import { useRooms } from './api';
import { EndRoomDialog, NewRoomDialog } from './RoomDialogs';
import { LiveIndicator } from './LiveIndicator';

const menuItem =
  'flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-accent-subtle';

/** doc/06 §2.2 Rooms list. Filters live in the URL (?q=) so a link reopens the same view. */
export function RoomsPage({ project, q }: { project: string; q: string }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const live = useProjectEvents(project);
  const rooms = useRooms(project);
  const canWrite = useCan('rooms:write');
  const summary = useProjectSummary(project);
  const now = useNow(1000);
  const [creating, setCreating] = useState(false);
  const [ending, setEnding] = useState<RoomDto | null>(null);

  const setQ = (v: string) =>
    void navigate({
      to: '/p/$project/rooms',
      params: { project },
      search: v ? { q: v } : {},
      replace: true,
    });
  const list = (rooms.data ?? []).filter(
    (r) => !q || r.name.toLowerCase().includes(q.toLowerCase()),
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold">{t('rooms.title')}</h1>
        <LiveIndicator state={live} updatedAt={rooms.dataUpdatedAt} />
        {canWrite ? (
          <Button variant="primary" className="ms-auto" onClick={() => setCreating(true)}>
            <Plus aria-hidden className="size-4" />
            {t('rooms.new')}
          </Button>
        ) : null}
      </div>

      <div className="relative max-w-sm">
        <Search
          aria-hidden
          className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted"
        />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label={t('rooms.filter')}
          placeholder={t('rooms.filter')}
          className="h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-1 ps-8 pe-3"
        />
      </div>

      {rooms.isPending ? (
        <Skeleton />
      ) : rooms.isError ? (
        <ErrorState error={rooms.error} onRetry={() => void rooms.refetch()} />
      ) : list.length === 0 ? (
        q ? (
          <EmptyState title={t('rooms.noMatch', { q })} />
        ) : (
          <EmptyState title={t('rooms.emptyTitle')} body={t('rooms.emptyBody')} />
        )
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-border bg-surface-1">
          <table className="w-full border-collapse text-start">
            <thead className="sticky top-14 bg-surface-1">
              <tr className="border-b border-border text-[12px] text-muted">
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('rooms.col.name')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('rooms.col.participants')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('rooms.col.duration')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('rooms.col.status')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('rooms.col.created')}
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">{t('common.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr
                  key={r.sid}
                  className="border-b border-border last:border-b-0 hover:bg-accent-subtle/40"
                >
                  <td className="px-3 py-2">
                    <Link
                      to="/p/$project/rooms/$room"
                      params={{ project, room: r.name }}
                      className="font-medium text-accent underline-offset-4 hover:underline"
                    >
                      <bdi dir="ltr">{r.name}</bdi>
                    </Link>
                  </td>
                  <td
                    className="px-3 py-2 tabular-nums"
                    aria-label={t('rooms.participantsCount', { count: r.numParticipants })}
                  >
                    {r.numParticipants}
                  </td>
                  <td className="px-3 py-2 tabular-nums" dir="ltr">
                    {r.createdAt ? formatDuration(r.createdAt, now) : t('time.never')}
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1">
                      <StatusBadge status="live">{t('live.live')}</StatusBadge>
                      {r.activeRecording ? (
                        <StatusBadge status="recording">{t('rooms.recording')}</StatusBadge>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted">
                    {r.createdAt ? (
                      <time
                        dateTime={r.createdAt}
                        title={formatDateTime(r.createdAt, i18n.language)}
                      >
                        {formatRelative(r.createdAt, i18n.language, now)}
                      </time>
                    ) : (
                      t('time.never')
                    )}
                  </td>
                  <td className="px-3 py-2 text-end">
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('rooms.rowMenu', { name: r.name })}
                        >
                          <MoreHorizontal aria-hidden className="size-4" />
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="end"
                          className="z-50 min-w-40 rounded-[var(--radius-card)] border border-border bg-surface-3 p-1 shadow-lg"
                        >
                          <DropdownMenu.Item
                            className={menuItem}
                            onSelect={() =>
                              void navigate({
                                to: '/p/$project/rooms/$room',
                                params: { project, room: r.name },
                              })
                            }
                          >
                            {t('rooms.open')}
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className={menuItem}
                            onSelect={() => void navigator.clipboard.writeText(r.name)}
                          >
                            {t('common.copy', { what: t('rooms.col.name') })}
                          </DropdownMenu.Item>
                          {canWrite ? (
                            <DropdownMenu.Item
                              className={`${menuItem} text-error`}
                              onSelect={() => setEnding(r)}
                            >
                              {t('rooms.end')}
                            </DropdownMenu.Item>
                          ) : null}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canWrite ? (
        <NewRoomDialog
          project={project}
          roomPrefix={summary?.roomPrefix ?? ''}
          open={creating}
          onOpenChange={setCreating}
        />
      ) : null}
      {ending ? (
        <EndRoomDialog
          project={project}
          room={ending.name}
          participants={ending.numParticipants}
          recording={ending.activeRecording}
          open={!!ending}
          onOpenChange={(o) => !o && setEnding(null)}
        />
      ) : null}
    </div>
  );
}
