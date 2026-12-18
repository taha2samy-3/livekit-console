/**
 * R6: the ONLY place that adds or strips the project room prefix (doc/03 §3).
 * APIs, the UI and MCP always see names without the prefix.
 */

export const PREFIX_SEPARATOR = '--';

export function roomPrefixFor(
  slug: string,
  mode: 'shared' | 'dedicated',
  isDefault = false,
): string {
  if (mode === 'dedicated' || isDefault) return '';
  return `${slug}${PREFIX_SEPARATOR}`;
}

export type ScopedProject = { roomPrefix: string };

/** `ticket-1` → `support--ticket-1` */
export function toLiveKitRoom(project: ScopedProject, room: string): string {
  return project.roomPrefix + room;
}

/** `support--ticket-1` → `ticket-1`, or null when the room does not belong to this project. */
export function fromLiveKitRoom(project: ScopedProject, fullName: string): string | null {
  if (!fullName.startsWith(project.roomPrefix)) return null;
  const short = fullName.slice(project.roomPrefix.length);
  return short.length > 0 ? short : null;
}

export function belongsTo(project: ScopedProject, fullName: string): boolean {
  return fromLiveKitRoom(project, fullName) !== null;
}

/**
 * Which project owns a LiveKit room (doc/08 §3): the longest matching prefix wins, so `support--`
 * beats a '' default project on the same connection. Returns undefined when nothing matches.
 */
export function resolveProjectForRoom<P extends ScopedProject>(
  projectsOnConnection: readonly P[],
  fullName: string,
): P | undefined {
  return [...projectsOnConnection]
    .sort((a, b) => b.roomPrefix.length - a.roomPrefix.length)
    .find((p) => belongsTo(p, fullName));
}
