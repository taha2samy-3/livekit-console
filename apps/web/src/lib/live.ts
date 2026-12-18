import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type LiveState = 'connecting' | 'open';

/** SSE event types that change room/participant lists (doc/09 §3). */
const ROOM_EVENTS = ['room.started', 'room.finished'];
const PARTICIPANT_EVENTS = [
  'participant.joined',
  'participant.left',
  'track.published',
  'track.unpublished',
];

export const roomsKey = (project: string) => ['rooms', project] as const;
export const roomKey = (project: string, room: string) => ['room', project, room] as const;
export const participantsKey = (project: string, room: string) =>
  ['participants', project, room] as const;

/**
 * One EventSource per project. Each event invalidates the matching TanStack queries, so lists
 * refresh without a page reload; EventSource reconnects by itself with Last-Event-ID.
 */
export function useProjectEvents(project: string): LiveState {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');

  useEffect(() => {
    const es = new EventSource(`/api/v1/projects/${encodeURIComponent(project)}/events/stream`);
    es.onopen = () => setState('open');
    es.onerror = () => setState('connecting');
    const onRoom = () => void qc.invalidateQueries({ queryKey: roomsKey(project) });
    const onParticipant = (e: MessageEvent<string>) => {
      void qc.invalidateQueries({ queryKey: roomsKey(project) });
      try {
        const room = (JSON.parse(e.data) as { room?: string }).room;
        if (room) {
          void qc.invalidateQueries({ queryKey: participantsKey(project, room) });
          void qc.invalidateQueries({ queryKey: roomKey(project, room) });
        }
      } catch {
        /* ignore malformed events */
      }
    };
    ROOM_EVENTS.forEach((t) => es.addEventListener(t, onRoom));
    PARTICIPANT_EVENTS.forEach((t) => es.addEventListener(t, onParticipant as EventListener));
    return () => es.close();
  }, [project, qc]);

  return state;
}

/** Ticks every `ms` so durations and "stale" indicators update. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
