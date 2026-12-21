import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Dialog as RDialog } from 'radix-ui';
import { Search } from 'lucide-react';
import type { Permission } from '@lkc/shared';
import { useMe } from '../../lib/session';
import { useRooms } from '../rooms/api';

export type Command = {
  id: string;
  label: string;
  group: string;
  /** Hidden without this permission (doc/06 §1.3: no dead ends). */
  permission?: Permission;
  run: () => void;
};

/** Case- and diacritic-insensitive match on every word (Arabic and Latin). */
export function matches(label: string, q: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f\u064b-\u065f]/g, '');
  const l = norm(label);
  return norm(q)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => l.includes(w));
}

/**
 * ⌘K / Ctrl+K (doc/06 §1.4): go to a page, open a live room, search sessions or "where is" by
 * identity. Arrow keys move, Enter runs, Esc closes. A listbox with aria-activedescendant.
 */
export function CommandPalette({ project, pages }: { project: string; pages: Command[] }) {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const rooms = useRooms(project);
  const perms = useMemo(() => new Set<Permission>(me.permissions), [me]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const commands = useMemo<Command[]>(() => {
    const term = q.trim();
    const list: Command[] = [
      ...pages,
      ...(rooms.data ?? []).slice(0, 50).map((r) => ({
        id: `room:${r.name}`,
        label: r.name,
        group: t('palette.rooms'),
        permission: 'rooms:read' as const,
        run: () =>
          void navigate({ to: '/p/$project/rooms/$room', params: { project, room: r.name } }),
      })),
      ...me.projects
        .filter((p) => p.slug !== project)
        .map((p) => ({
          id: `project:${p.slug}`,
          label: t('palette.switchTo', { name: p.name }),
          group: t('palette.projects'),
          run: () => void navigate({ to: '/p/$project/overview', params: { project: p.slug } }),
        })),
    ];
    const visible = list.filter((c) => !c.permission || perms.has(c.permission));
    const found = term ? visible.filter((c) => matches(`${c.label} ${c.group}`, term)) : visible;
    // Free-text searches always come last when something is typed.
    if (term && perms.has('rooms:read'))
      found.push(
        {
          id: 'search:whereis',
          label: t('palette.whereIs', { q: term }),
          group: t('palette.search'),
          run: () =>
            void navigate({
              to: '/p/$project/whereis',
              params: { project },
              search: { q: term } as never,
            }),
        },
        {
          id: 'search:sessions',
          label: t('palette.sessions', { q: term }),
          group: t('palette.search'),
          run: () =>
            void navigate({
              to: '/p/$project/sessions',
              params: { project },
              search: { identity: term } as never,
            }),
        },
      );
    return found.slice(0, 30);
  }, [q, pages, rooms.data, me.projects, project, perms, navigate, t]);

  useEffect(() => setActive(0), [q]);
  const run = (c: Command | undefined) => {
    if (!c) return;
    setOpen(false);
    setQ('');
    c.run();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden h-9 items-center gap-2 rounded border border-border-strong px-2.5 text-[13px] text-muted hover:text-text sm:inline-flex"
        aria-keyshortcuts="Control+K Meta+K"
      >
        <Search aria-hidden className="size-4" />
        {t('palette.open')}
        <kbd className="rounded border border-border px-1 text-[11px]" dir="ltr">
          {t('palette.shortcut')}
        </kbd>
      </button>
      <RDialog.Root open={open} onOpenChange={setOpen}>
        <RDialog.Portal>
          <RDialog.Overlay className="fixed inset-0 z-50 bg-[color-mix(in_srgb,var(--bg)_70%,transparent)]" />
          <RDialog.Content
            aria-describedby={undefined}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              inputRef.current?.focus();
            }}
            className="fixed start-1/2 top-[15vh] z-50 w-[min(36rem,calc(100vw-2rem))] rounded-[var(--radius-dialog)] border border-border bg-surface-2 shadow-xl ltr:-translate-x-1/2 rtl:translate-x-1/2"
          >
            <RDialog.Title className="sr-only">{t('palette.title')}</RDialog.Title>
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={commands[active] ? `${listId}-${active}` : undefined}
              aria-label={t('palette.title')}
              placeholder={t('palette.placeholder')}
              className="h-12 w-full border-b border-border bg-transparent px-4 text-text outline-none"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((a) => Math.min(a + 1, commands.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((a) => Math.max(a - 1, 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  run(commands[active]);
                }
              }}
            />
            <ul
              id={listId}
              role="listbox"
              aria-label={t('palette.results')}
              className="max-h-[50vh] overflow-auto p-2"
            >
              {commands.length === 0 ? (
                <li className="p-3 text-muted">{t('palette.empty')}</li>
              ) : (
                commands.map((c, i) => (
                  <li
                    key={c.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => run(c)}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded px-3 py-2 ${i === active ? 'bg-accent-subtle text-text' : 'text-text'}`}
                  >
                    <span>{c.label}</span>
                    <span className="text-[12px] text-muted">{c.group}</span>
                  </li>
                ))
              )}
            </ul>
          </RDialog.Content>
        </RDialog.Portal>
      </RDialog.Root>
    </>
  );
}
