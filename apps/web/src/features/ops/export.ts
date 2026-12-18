import type { WideEventDto } from '@lkc/shared';

/** CSV cell: quoted, and formula-leading characters neutralised (CSV injection, doc/13). */
export function csvCell(v: unknown): string {
  let s =
    v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const COLS: Array<keyof WideEventDto> = [
  'tsStart',
  'tsEnd',
  'type',
  'room',
  'identity',
  'kind',
  'status',
  'durationMs',
  'traceId',
  'attrs',
];

export function toCsv(events: WideEventDto[]): string {
  return (
    [
      COLS.map(csvCell).join(','),
      ...events.map((e) => COLS.map((c) => csvCell(e[c])).join(',')),
    ].join('\r\n') + '\r\n'
  );
}
