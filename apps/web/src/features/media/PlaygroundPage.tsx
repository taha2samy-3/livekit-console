import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from 'livekit-client';
import { Activity, LogIn, LogOut, Trash2, Users, VideoOff } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useToast } from '../../components/ui/Toaster';
import { usePlaygroundToken } from './api';
import { Field, PageHeader, input } from './ui';

type Mode = 'observe' | 'hidden' | 'publish';
type EventCategory = 'all' | 'participant' | 'track' | 'speaker' | 'system';
type LogLine = { id: number; at: string; category: Exclude<EventCategory, 'all'>; text: string };
const MAX_LOG = 200;
const CATEGORIES: EventCategory[] = ['all', 'participant', 'track', 'speaker', 'system'];

/**
 * doc/06 §2.11 Playground: join a room from the browser with a 15-minute token. `observe` and
 * `hidden` only subscribe; the events panel shows what the room does, live.
 */
export function PlaygroundPage({ project, room: initialRoom }: { project: string; room: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const join = usePlaygroundToken(project);
  const [room, setRoom] = useState(initialRoom);
  const [mode, setMode] = useState<Mode>('observe');
  const [lk, setLk] = useState<Room | null>(null);
  const [participants, setParticipants] = useState<RemoteParticipant[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [category, setCategory] = useState<EventCategory>('all');
  const media = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const add = (cat: LogLine['category'], text: string) =>
    setLog((l) =>
      [
        {
          id: ++seq.current,
          at: new Date().toISOString().slice(11, 19),
          category: cat,
          text,
        },
        ...l,
      ].slice(0, MAX_LOG),
    );

  const filteredLog = useMemo(
    () => (category === 'all' ? log : log.filter((l) => l.category === category)),
    [log, category],
  );

  useEffect(() => () => void lk?.disconnect(), [lk]);

  const connect = () =>
    join.mutate(
      { room: room.trim(), mode },
      {
        onSuccess: async (tok) => {
          const r = new Room({ adaptiveStream: true });
          const refresh = () => setParticipants([...r.remoteParticipants.values()]);
          r.on(RoomEvent.ParticipantConnected, (p) => {
            add('participant', t('playground.ev.joined', { who: p.identity }));
            refresh();
          })
            .on(RoomEvent.ParticipantDisconnected, (p) => {
              add('participant', t('playground.ev.left', { who: p.identity }));
              refresh();
            })
            .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p) => {
              add('track', t('playground.ev.track', { who: p.identity, kind: track.kind }));
              const el = track.attach();
              el.dataset['sid'] = track.sid;
              if (track.kind === Track.Kind.Video) {
                el.className = 'w-full rounded-[var(--radius-control)] bg-bg aspect-video';
                el.setAttribute('aria-label', t('playground.videoOf', { who: p.identity }));
              }
              media.current?.appendChild(el);
            })
            .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
              track.detach().forEach((el) => el.remove());
            })
            .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
              if (speakers.length)
                add(
                  'speaker',
                  t('playground.ev.speaking', { who: speakers.map((s) => s.identity).join(', ') }),
                );
            })
            .on(RoomEvent.DataReceived, (_payload, p) =>
              add('system', t('playground.ev.data', { who: p?.identity ?? '?' })),
            )
            .on(RoomEvent.Disconnected, () => {
              add('system', t('playground.ev.disconnected'));
              setLk(null);
              setParticipants([]);
              if (media.current) media.current.innerHTML = '';
            });
          try {
            await r.connect(tok.url, tok.token);
            add('system', t('playground.ev.connected', { room: room.trim() }));
            if (mode === 'publish') await r.localParticipant.enableCameraAndMicrophone();
            setLk(r);
            refresh();
          } catch (e) {
            toast.error(e);
            await r.disconnect();
          }
        },
        onError: (e) => toast.error(e),
      },
    );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('playground.title')} description={t('playground.intro')}>
        <StatusBadge status={lk ? 'live' : 'info'}>
          {lk ? t('playground.connected') : t('playground.disconnected')}
        </StatusBadge>
      </PageHeader>

      <section
        aria-label={t('playground.connectionBar')}
        className="rounded-[var(--radius-card)] border border-border bg-surface-1 p-4"
      >
        <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-[minmax(14rem,1.4fr)_minmax(12rem,1fr)_auto]">
          <Field label={t('playground.room')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                placeholder={t('playground.roomPlaceholder')}
                value={room}
                disabled={!!lk}
                onChange={(e) => setRoom(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('playground.mode')}>
            {(p) => (
              <select
                {...p}
                className={input}
                value={mode}
                disabled={!!lk}
                onChange={(e) => setMode(e.target.value as Mode)}
              >
                {(['observe', 'hidden', 'publish'] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`playground.modes.${m}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {lk ? (
            <Button variant="danger" onClick={() => void lk.disconnect()}>
              <LogOut aria-hidden className="size-4" />
              {t('playground.leave')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!room.trim()}
              loading={join.isPending}
              onClick={connect}
            >
              <LogIn aria-hidden className="size-4" />
              {t('playground.join')}
            </Button>
          )}
        </div>
        <p className="mt-2 text-[12px] text-muted">{t(`playground.modeHint.${mode}`)}</p>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
        <section
          aria-labelledby="pg-media"
          className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-1"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-1 px-4 py-3">
            <h2 id="pg-media" className="flex items-center gap-2 text-[14px] font-semibold">
              <Users aria-hidden className="size-4 text-muted" />
              {t('playground.participants', { count: participants.length })}
            </h2>
            {participants.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5">
                {participants.map((p) => (
                  <li
                    key={p.sid}
                    className="rounded border border-border bg-surface-2 px-2 py-0.5 font-mono text-[12px]"
                  >
                    <bdi dir="ltr">{p.identity}</bdi>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="stage-grid relative min-h-96 flex-1 p-4">
            <div ref={media} className="grid grid-cols-1 gap-3 sm:grid-cols-2" />
            {participants.length === 0 ? (
              <div className="flex h-full min-h-88 flex-col items-center justify-center gap-2 text-center">
                <VideoOff aria-hidden className="size-7 text-muted" />
                <p className="font-medium text-text">
                  {lk ? t('playground.stageEmptyConnected') : t('playground.stageEmptyTitle')}
                </p>
                <p className="max-w-sm text-[13px] text-muted">
                  {lk ? t('playground.stageEmptyConnectedBody') : t('playground.stageEmptyBody')}
                </p>
              </div>
            ) : null}
          </div>
        </section>

        <section
          aria-labelledby="pg-events"
          className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-1"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 id="pg-events" className="flex items-center gap-2 text-[14px] font-semibold">
              <Activity aria-hidden className="size-4 text-muted" />
              {t('playground.events')}
            </h2>
            {log.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => setLog([])}>
                <Trash2 aria-hidden className="size-3.5" />
                {t('playground.clearEvents')}
              </Button>
            ) : null}
          </div>
          <div
            role="group"
            aria-label={t('playground.filterEvents')}
            className="flex flex-wrap gap-1 border-b border-border bg-surface-2 px-3 py-2"
          >
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
                className={`rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px] transition-colors duration-100 ${
                  category === c
                    ? 'border-accent bg-accent-subtle font-medium text-accent'
                    : 'border-transparent text-muted hover:bg-surface-3 hover:text-text'
                }`}
              >
                {t(`playground.categories.${c}`)}
              </button>
            ))}
          </div>
          <div className="min-h-96 flex-1 overflow-auto bg-surface-2">
            {filteredLog.length === 0 ? (
              <div className="flex h-full min-h-88 flex-col items-center justify-center gap-1.5 px-4 text-center">
                <p className="text-[13px] font-medium text-text">{t('playground.eventsEmpty')}</p>
                <p className="text-[12px] text-muted">{t('playground.eventsEmptyBody')}</p>
              </div>
            ) : (
              <ol
                aria-live="polite"
                className="flex flex-col divide-y divide-border p-2 font-mono text-[12px]"
              >
                {filteredLog.map((l) => (
                  <li key={l.id} className="flex items-start gap-2 px-2 py-1.5">
                    <span className="shrink-0 tabular-nums text-muted" dir="ltr">
                      {l.at}
                    </span>
                    <span className="font-sans text-[13px] text-text">{l.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
