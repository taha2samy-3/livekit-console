import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateRoomInput, ParticipantDto, RoomDto, UpdateParticipantInput } from '@lkc/shared';
import { api, projectPath } from '../../lib/api';
import { participantsKey, roomKey, roomsKey } from '../../lib/live';

const enc = encodeURIComponent;
/** doc/06 §2.3: SSE drives updates; polling every 10 s is the safety net. */
const POLL_MS = 10_000;

export function useRooms(project: string) {
  return useQuery({
    queryKey: roomsKey(project),
    queryFn: () => api<{ items: RoomDto[] }>(projectPath(project, '/rooms')).then((r) => r.items),
    refetchInterval: POLL_MS,
  });
}

export function useRoom(project: string, room: string) {
  return useQuery({
    queryKey: roomKey(project, room),
    queryFn: () => api<RoomDto>(projectPath(project, `/rooms/${enc(room)}`)),
    refetchInterval: POLL_MS,
    retry: (n, err) => (err as { status?: number }).status !== 404 && n < 2,
  });
}

export function useParticipants(project: string, room: string) {
  return useQuery({
    queryKey: participantsKey(project, room),
    queryFn: () =>
      api<{ items: ParticipantDto[] }>(
        projectPath(project, `/rooms/${enc(room)}/participants`),
      ).then((r) => r.items),
    refetchInterval: POLL_MS,
  });
}

export function useCreateRoom(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateRoomInput) =>
      api<RoomDto>(projectPath(project, '/rooms'), { method: 'POST', json: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: roomsKey(project) }),
  });
}

export function useEndRoom(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (room: string) =>
      api<void>(projectPath(project, `/rooms/${enc(room)}`), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: roomsKey(project) }),
  });
}

export function useMuteTrack(project: string, room: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { identity: string; trackSid: string; muted: boolean }) =>
      api<{ sid: string; muted: boolean }>(
        projectPath(
          project,
          `/rooms/${enc(room)}/participants/${enc(v.identity)}/tracks/${enc(v.trackSid)}/mute`,
        ),
        { method: 'POST', json: { muted: v.muted } },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: participantsKey(project, room) }),
  });
}

export function useRemoveParticipant(project: string, room: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (identity: string) =>
      api<void>(projectPath(project, `/rooms/${enc(room)}/participants/${enc(identity)}`), {
        method: 'DELETE',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: participantsKey(project, room) }),
  });
}

export function useUpdateParticipant(project: string, room: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { identity: string; input: UpdateParticipantInput }) =>
      api<ParticipantDto>(
        projectPath(project, `/rooms/${enc(room)}/participants/${enc(v.identity)}`),
        { method: 'PATCH', json: v.input },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: participantsKey(project, room) }),
  });
}
