import {
  startEgressSchema,
  type EgressPresetDto,
  type EgressType,
  type StartEgressInput,
} from '@lkc/shared';

/** The wizard's flat state (doc/06 §2.6). Strings so inputs stay controlled. */
export type EgressForm = {
  type: EgressType;
  room: string;
  url: string;
  identity: string;
  audioTrackId: string;
  videoTrackId: string;
  trackId: string;
  layout: string;
  encoding: '' | 'H264_720P_30' | 'H264_720P_60' | 'H264_1080P_30' | 'H264_1080P_60';
  audioOnly: boolean;
  storageTargetId: string;
  /** One rtmp(s):// URL per line. */
  streams: string;
  presetId: string;
};

export const emptyEgressForm = (room = ''): EgressForm => ({
  type: 'room_composite',
  room,
  url: '',
  identity: '',
  audioTrackId: '',
  videoTrackId: '',
  trackId: '',
  layout: '',
  encoding: '',
  audioOnly: false,
  storageTargetId: '',
  streams: '',
  presetId: '',
});

/** Which inputs each type shows. Everything else is left out of the request. */
export const EGRESS_FIELDS: Record<EgressType, Array<keyof EgressForm>> = {
  room_composite: ['room', 'layout', 'audioOnly', 'encoding', 'storageTargetId', 'streams'],
  web: ['url', 'audioOnly', 'encoding', 'storageTargetId', 'streams'],
  participant: ['room', 'identity', 'encoding', 'storageTargetId', 'streams'],
  track_composite: [
    'room',
    'audioTrackId',
    'videoTrackId',
    'encoding',
    'storageTargetId',
    'streams',
  ],
  track: ['room', 'trackId', 'storageTargetId'],
};

/** Form → API request: only the fields of the chosen type, trimmed. */
export function toEgressRequest(f: EgressForm): StartEgressInput {
  const has = (k: keyof EgressForm) => EGRESS_FIELDS[f.type].includes(k);
  const str = (k: 'room' | 'url' | 'identity' | 'audioTrackId' | 'videoTrackId' | 'trackId') =>
    has(k) && f[k].trim() ? { [k]: f[k].trim() } : {};
  const streamUrls = has('streams')
    ? f.streams
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return {
    type: f.type,
    ...str('room'),
    ...str('url'),
    ...str('identity'),
    ...str('audioTrackId'),
    ...str('videoTrackId'),
    ...str('trackId'),
    options: {
      ...(has('layout') && f.layout ? { layout: f.layout } : {}),
      ...(has('audioOnly') && f.audioOnly ? { audioOnly: true } : {}),
      ...(has('encoding') && f.encoding ? { encoding: f.encoding } : {}),
    },
    output: {
      ...(f.storageTargetId ? { storageTargetId: f.storageTargetId } : {}),
      streamUrls,
    },
    ...(f.presetId ? { presetId: f.presetId } : {}),
  };
}

/** Field → first validation message, from the same schema the server uses. */
export function validateEgress(f: EgressForm): Partial<Record<string, string>> {
  const r = startEgressSchema.safeParse(toEgressRequest(f));
  if (r.success) return {};
  const out: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    out[key] ??= issue.message;
  }
  return out;
}

/** Choosing a preset fills the form (explicit fields still win on the server). */
export function applyPreset(f: EgressForm, p: EgressPresetDto): EgressForm {
  return {
    ...f,
    type: p.type,
    presetId: p.id,
    layout: p.options.layout ?? '',
    encoding: p.options.encoding ?? '',
    audioOnly: !!p.options.audioOnly,
    storageTargetId: p.output.storageTargetId ?? f.storageTargetId,
  };
}
