'use client';

import { useEffect, useRef, useState } from 'react';
import {
  LocalAudioTrack,
  Room,
  RoomEvent,
  Track,
  type Participant,
  type RemoteTrack,
} from 'livekit-client';

type User = { sub: string; name: string; email?: string; mode: 'keycloak' | 'guest' };
type LogLine = { id: number; at: string; text: string };
type SimVoice = {
  track: LocalAudioTrack;
  stop: () => void;
};

/** Generates a gentle pulsed tone via Web Audio API so you can test LiveKit audio with no mic. */
function createSimulatedVoice(): SimVoice {
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = 340;
  gain.gain.value = 0;
  osc.connect(gain);
  gain.connect(dest);
  osc.start();

  // Speech-like on/off cadence so ActiveSpeakers and recording waveforms visibly pulse.
  let on = true;
  const tick = () => {
    const now = ctx.currentTime;
    gain.gain.setTargetAtTime(on ? 0.14 : 0.0, now, 0.04);
    osc.frequency.setTargetAtTime(on ? 310 + Math.random() * 140 : 340, now, 0.06);
    on = !on;
  };
  tick();
  const timer = window.setInterval(tick, 650);

  const mediaTrack = dest.stream.getAudioTracks()[0]!;
  const track = new LocalAudioTrack(mediaTrack, undefined, false);

  return {
    track,
    stop: () => {
      window.clearInterval(timer);
      osc.stop();
      track.stop();
      void ctx.close();
    },
  };
}

export function VoiceApp({
  user,
  hasOidc,
  allowGuest,
  defaultRoom,
  roomPrefix,
  configError,
}: {
  user: User | null;
  hasOidc: boolean;
  allowGuest: boolean;
  defaultRoom: string;
  roomPrefix: string;
  configError: string | null;
}) {
  const [guestName, setGuestName] = useState('');
  const [roomName, setRoomName] = useState(defaultRoom);
  const [lkRoom, setLkRoom] = useState<Room | null>(null);
  const [connectedInfo, setConnectedInfo] = useState<{ fullRoom: string; identity: string } | null>(
    null,
  );
  const [peers, setPeers] = useState<Participant[]>([]);
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set());
  const [micOn, setMicOn] = useState(false);
  const [simOn, setSimOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const audioSink = useRef<HTMLDivElement>(null);
  const simRef = useRef<SimVoice | null>(null);
  const seq = useRef(0);

  const addLog = (text: string) =>
    setLog((prev) =>
      [{ id: ++seq.current, at: new Date().toISOString().slice(11, 19), text }, ...prev].slice(
        0,
        100,
      ),
    );

  useEffect(() => {
    return () => {
      simRef.current?.stop();
      simRef.current = null;
      void lkRoom?.disconnect();
    };
  }, [lkRoom]);

  const signInGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const res = await fetch('/api/auth/guest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: guestName }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? 'Sign-in failed');
      return;
    }
    window.location.reload();
  };

  const signOut = async () => {
    await lkRoom?.disconnect();
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.reload();
  };

  const refreshPeers = (r: Room) =>
    setPeers([r.localParticipant, ...r.remoteParticipants.values()]);

  const joinRoom = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ room: roomName.trim() }),
      });
      const data = (await res.json()) as {
        url: string;
        token: string;
        fullRoom: string;
        identity: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? 'Failed to fetch token');

      const r = new Room({ adaptiveStream: true });
      r.on(RoomEvent.ParticipantConnected, (p) => {
        addLog(`Joined: ${p.name || p.identity}`);
        refreshPeers(r);
      })
        .on(RoomEvent.ParticipantDisconnected, (p) => {
          addLog(`Left: ${p.name || p.identity}`);
          refreshPeers(r);
        })
        .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p) => {
          if (track.kind === Track.Kind.Audio) {
            const el = track.attach();
            el.dataset.sid = track.sid;
            audioSink.current?.appendChild(el);
            addLog(`Receiving audio from ${p.name || p.identity}`);
          }
          refreshPeers(r);
        })
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          track.detach().forEach((el) => el.remove());
          refreshPeers(r);
        })
        .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
          setSpeakingIds(new Set(speakers.map((s) => s.identity)));
        })
        .on(RoomEvent.Disconnected, (reason) => {
          addLog(`Disconnected (${String(reason ?? 'closed')})`);
          simRef.current?.stop();
          simRef.current = null;
          setSimOn(false);
          setMicOn(false);
          setLkRoom(null);
          setConnectedInfo(null);
          setPeers([]);
          if (audioSink.current) audioSink.current.innerHTML = '';
        });

      await r.connect(data.url, data.token);
      setLkRoom(r);
      setConnectedInfo({ fullRoom: data.fullRoom, identity: data.identity });
      refreshPeers(r);
      addLog(`Connected to ${data.fullRoom} as ${data.identity}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const leaveRoom = async () => {
    simRef.current?.stop();
    simRef.current = null;
    setSimOn(false);
    setMicOn(false);
    await lkRoom?.disconnect();
  };

  const toggleMic = async () => {
    if (!lkRoom) return;
    setError(null);
    try {
      const next = !micOn;
      await lkRoom.localParticipant.setMicrophoneEnabled(next);
      setMicOn(next);
      addLog(next ? 'Microphone unmuted' : 'Microphone muted');
      refreshPeers(lkRoom);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggleSimVoice = async () => {
    if (!lkRoom) return;
    setError(null);
    try {
      if (simRef.current) {
        await lkRoom.localParticipant.unpublishTrack(simRef.current.track);
        simRef.current.stop();
        simRef.current = null;
        setSimOn(false);
        addLog('Simulated voice stopped');
      } else {
        const sim = createSimulatedVoice();
        await lkRoom.localParticipant.publishTrack(sim.track, {
          name: 'simulated-voice',
          source: Track.Source.Microphone,
        });
        simRef.current = sim;
        setSimOn(true);
        addLog('Simulated voice publishing (pulsed tone)');
      }
      refreshPeers(lkRoom);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <main className="wrap">
      <header className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '20px' }}>LiveKit Test Voice</h1>
          <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: '13px' }}>
            Minimal voice client + backend for testing rooms, Keycloak identity, and Console
            actions.
          </p>
        </div>
        {user ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span className="badge">
              {user.name} ({user.mode})
            </span>
            <button type="button" onClick={signOut}>
              Sign out
            </button>
          </div>
        ) : null}
      </header>

      {configError ? (
        <section className="card">
          <div className="card-body">
            <strong>Configuration error</strong>
            <p className="mono muted" style={{ margin: 0 }}>
              {configError}
            </p>
          </div>
        </section>
      ) : !user ? (
        <section className="card">
          <div className="card-head">
            <strong>Sign in</strong>
          </div>
          <div className="card-body">
            {hasOidc ? (
              <a className="btn primary" href="/api/auth/login">
                Sign in with Keycloak
              </a>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                Keycloak OIDC is not configured (set <code>OIDC_ISSUER</code> and{' '}
                <code>OIDC_CLIENT_ID</code>).
              </p>
            )}
            {allowGuest ? (
              <form
                onSubmit={signInGuest}
                className="row"
                style={{ borderTop: '1px solid var(--border)', paddingTop: '0.75rem' }}
              >
                <label>
                  Guest display name (testing only)
                  <input
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Alice"
                    required
                  />
                </label>
                <button type="submit" disabled={!guestName.trim()}>
                  Continue as guest
                </button>
              </form>
            ) : null}
            {error ? <p style={{ color: 'var(--danger)', margin: 0 }}>{error}</p> : null}
          </div>
        </section>
      ) : (
        <>
          <section className="card">
            <div className="card-head">
              <strong>Voice room</strong>
              <span className={`badge ${lkRoom ? 'live' : ''}`}>
                {lkRoom ? 'Connected' : 'Disconnected'}
              </span>
            </div>
            <div className="card-body">
              <div className="row">
                <label>
                  Room name {roomPrefix ? `(prefix "${roomPrefix}" added automatically)` : ''}
                  <input
                    value={roomName}
                    onChange={(e) => setRoomName(e.target.value)}
                    disabled={!!lkRoom}
                    dir="ltr"
                  />
                </label>
                {lkRoom ? (
                  <button type="button" className="danger" onClick={leaveRoom}>
                    Leave room
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !roomName.trim()}
                    onClick={joinRoom}
                  >
                    {busy ? 'Joining…' : 'Join room'}
                  </button>
                )}
              </div>

              {lkRoom ? (
                <div className="row">
                  <button type="button" className={micOn ? 'primary' : ''} onClick={toggleMic}>
                    {micOn ? 'Mute mic' : 'Unmute mic'}
                  </button>
                  <button type="button" className={simOn ? 'primary' : ''} onClick={toggleSimVoice}>
                    {simOn ? 'Stop simulated voice' : 'Play simulated voice'}
                  </button>
                </div>
              ) : null}

              {connectedInfo ? (
                <p className="mono muted" style={{ margin: 0 }}>
                  room={connectedInfo.fullRoom} · identity={connectedInfo.identity}
                </p>
              ) : null}
              {error ? <p style={{ color: 'var(--danger)', margin: 0 }}>{error}</p> : null}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <strong>Participants ({peers.length})</strong>
            </div>
            <div className="card-body">
              {peers.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Join a room to see participants and talk.
                </p>
              ) : (
                <ul className="list">
                  {peers.map((p) => {
                    const speaking = speakingIds.has(p.identity);
                    const isLocal = p === lkRoom?.localParticipant;
                    return (
                      <li key={p.sid} className={`peer ${speaking ? 'speaking' : ''}`}>
                        <div>
                          <strong>{p.name || p.identity}</strong>{' '}
                          {isLocal ? <span className="muted">(you)</span> : null}
                          <div className="mono muted">{p.identity}</div>
                        </div>
                        <span className={`badge ${speaking ? 'live' : ''}`}>
                          {speaking ? 'Speaking' : 'Idle'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <strong>Room events</strong>
            </div>
            <div className="card-body">
              <ol className="log">
                {log.length === 0 ? (
                  <li className="muted">No events yet.</li>
                ) : (
                  log.map((l) => (
                    <li key={l.id}>
                      <span className="mono muted">{l.at}</span> {l.text}
                    </li>
                  ))
                )}
              </ol>
            </div>
          </section>
        </>
      )}

      <div ref={audioSink} hidden />
    </main>
  );
}
