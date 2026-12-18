import type { ParticipantDto, UpdateParticipantInput } from '@lkc/shared';

export const SOURCES = ['camera', 'microphone', 'screen_share', 'screen_share_audio'] as const;
export type Source = (typeof SOURCES)[number];

/** What the drawer form edits. Metadata and attributes are plain text (JSON for attributes). */
export type ParticipantForm = {
  name: string;
  metadata: string;
  attributes: string;
  canSubscribe: boolean;
  canPublish: boolean;
  canPublishData: boolean;
  sources: Source[];
};

/** Fields the user can get wrong, keyed for aria-describedby. */
export type FormErrors = Partial<Record<'attributes', 'invalid' | 'notStrings'>>;

export function toForm(p: ParticipantDto): ParticipantForm {
  const perm = p.permission ?? {};
  return {
    name: p.name,
    metadata: p.metadata,
    attributes: Object.keys(p.attributes).length ? JSON.stringify(p.attributes, null, 2) : '',
    canSubscribe: perm.canSubscribe ?? true,
    canPublish: perm.canPublish ?? true,
    canPublishData: perm.canPublishData ?? true,
    sources: (perm.canPublishSources ?? []) as Source[],
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/**
 * Only the fields that changed are sent (the server audits exactly what is in the request).
 * Returns `null` when nothing changed.
 */
export function buildUpdate(
  form: ParticipantForm,
  p: ParticipantDto,
): { input: UpdateParticipantInput } | { errors: FormErrors } | null {
  const before = toForm(p);
  const input: UpdateParticipantInput = {};
  if (form.name !== before.name) input.name = form.name;
  if (form.metadata !== before.metadata) input.metadata = form.metadata;
  if (form.attributes.trim() !== before.attributes.trim()) {
    let parsed: unknown;
    try {
      parsed = form.attributes.trim() ? JSON.parse(form.attributes) : {};
    } catch {
      return { errors: { attributes: 'invalid' } };
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.values(parsed).some((v) => typeof v !== 'string')
    ) {
      return { errors: { attributes: 'notStrings' } };
    }
    input.attributes = parsed as Record<string, string>;
  }
  const permission: NonNullable<UpdateParticipantInput['permission']> = {};
  if (form.canSubscribe !== before.canSubscribe) permission.canSubscribe = form.canSubscribe;
  if (form.canPublish !== before.canPublish) permission.canPublish = form.canPublish;
  if (form.canPublishData !== before.canPublishData)
    permission.canPublishData = form.canPublishData;
  if (!sameSet(form.sources, before.sources)) permission.canPublishSources = form.sources;
  if (Object.keys(permission).length > 0) input.permission = permission;
  return Object.keys(input).length > 0 ? { input } : null;
}
