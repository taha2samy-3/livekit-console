import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from 'livekit-client';
import { LogIn, LogOut } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useToast } from '../../components/ui/Toaster';
import { usePlaygroundToken } from './api';
import { Field, PageHeader, input } from './ui';

type Mode = 'observe' | 'hidden' | 'publish';
type LogLine = { id: number; at: string; text: string };
const MAX_LOG = 200;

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
  const media = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const add = (text: string) =>
    setLog((l) =>
      [{ id: ++seq.current, at: new Date().toISOString().slice(11, 19), text }, ...l].slice(
        0,
        MAX_LOG,
      ),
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
            add(t('playground.ev.joined', { who: p.identity }));
            refresh();
          })
            .on(RoomEvent.ParticipantDisconnected, (p) => {
              add(t('playground.ev.left', { who: p.identity }));
              refresh();
            })
            .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p) => {
              add(t('playground.ev.track', { who: p.identity, kind: track.kind }));
              const el = track.attach();
              el.dataset['sid'] = track.sid;
              if (track.kind === Track.Kind.Video) {
                el.className = 'w-full rounded bg-black aspect-video';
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
                  t('playground.ev.speaking', { who: speakers.map((s) => s.identity).join(', ') }),
                );
            })
            .on(RoomEvent.DataReceived, (_payload, p) =>
              add(t('playground.ev.data', { who: p?.identity ?? '?' })),
            )
            .on(RoomEvent.Disconnected, () => {
              add(t('playground.ev.disconnected'));
              setLk(null);
              setParticipants([]);
              if (media.current) media.current.innerHTML = '';
            });
          try {
            await r.connect(tok.url, tok.token);
            add(t('playground.ev.connected', { room: room.trim() }));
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
      <PageHeader title={t('playground.title')} />
      <p className="text-muted">{t('playground.intro')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-60">
          <Field label={t('playground.room')}>
            {(p) => (
              <input
                {...p}
                className={input}
                dir="ltr"
                value={room}
                disabled={!!lk}
                onChange={(e) => setRoom(e.target.value)}
              />
            )}
          </Field>
        </div>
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
        {lk ? <StatusBadge status="live">{t('playground.connected')}</StatusBadge> : null}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="pg-media" className="flex flex-col gap-2">
          <h2 id="pg-media" className="font-semibold">
            {t('playground.participants', { count: participants.length })}
          </h2>
          <ul className="flex flex-wrap gap-2">
            {participants.map((p) => (
              <li key={p.sid} className="rounded border border-border px-2 py-0.5 text-[13px]">
                <bdi dir="ltr">{p.identity}</bdi>
              </li>
            ))}
          </ul>
          <div ref={media} className="grid grid-cols-1 gap-2 sm:grid-cols-2" />
        </section>
        <section aria-labelledby="pg-events" className="flex flex-col gap-2">
          <h2 id="pg-events" className="font-semibold">
            {t('playground.events')}
          </h2>
          <ol
            aria-live="polite"
            className="flex max-h-96 flex-col gap-1 overflow-auto rounded-[var(--radius-card)] border border-border bg-surface-1 p-2 text-[13px]"
          >
            {log.map((l) => (
              <li key={l.id}>
                <span className="font-mono text-muted" dir="ltr">
                  {l.at}
                </span>{' '}
                {l.text}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
