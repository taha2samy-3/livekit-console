import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { DropdownMenu } from 'radix-ui';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Contrast,
  Languages,
  Gauge,
  History,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Sun,
  CircleDot,
  Film,
  Radio,
  HardDrive,
  KeyRound,
  FlaskConical,
  Webhook,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  UserSearch,
  Phone,
  Bot,
  ListTree,
  Settings,
  Workflow,
  Bell,
  GitBranch,
  PlugZap,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@lkc/shared';
import { LANGS, setLang, type Lang } from '../../i18n';
import { Logo } from '../../components/ui/Logo';
import { getMe, logout } from '../../lib/api';
import { getThemePref, setThemePref, THEMES, type ThemePref } from '../../lib/theme';
import { useCan, useMe, useProjectSummary } from '../../lib/session';
import { useNow } from '../../lib/live';
import { useRooms } from '../rooms/api';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/Dialog';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { ShortcutsSheet } from '../phase3/ShortcutsSheet';
import { CommandPalette } from './CommandPalette';

type NavItem = {
  to:
    | '/p/$project/overview'
    | '/p/$project/rooms'
    | '/p/$project/sessions'
    | '/p/$project/whereis'
    | '/p/$project/audit'
    | '/p/$project/egress'
    | '/p/$project/recordings'
    | '/p/$project/ingress'
    | '/p/$project/storage'
    | '/p/$project/tokens'
    | '/p/$project/playground'
    | '/p/$project/webhooks'
    | '/p/$project/telephony'
    | '/p/$project/agents'
    | '/p/$project/events'
    | '/p/$project/automations'
    | '/p/$project/alerts'
    | '/p/$project/flows'
    | '/p/$project/mcp'
    | '/p/$project/settings';
  labelKey: string;
  icon: LucideIcon;
  permission: Permission;
};

/** Sidebar entries (doc/06 §1.2). Items without permission are not rendered. More arrive per task. */
const NAV: Array<{ groupKey: string; items: NavItem[] }> = [
  {
    groupKey: 'nav.live',
    items: [
      {
        to: '/p/$project/overview',
        labelKey: 'nav.overview',
        icon: Gauge,
        permission: 'rooms:read',
      },
      {
        to: '/p/$project/rooms',
        labelKey: 'nav.rooms',
        icon: LayoutGrid,
        permission: 'rooms:read',
      },
      {
        to: '/p/$project/whereis',
        labelKey: 'nav.whereis',
        icon: UserSearch,
        permission: 'rooms:read',
      },
    ],
  },
  {
    groupKey: 'nav.history',
    items: [
      {
        to: '/p/$project/sessions',
        labelKey: 'nav.sessions',
        icon: History,
        permission: 'rooms:read',
      },
      {
        to: '/p/$project/events',
        labelKey: 'nav.events',
        icon: ListTree,
        permission: 'events:read',
      },
    ],
  },
  {
    groupKey: 'nav.media',
    items: [
      {
        to: '/p/$project/egress',
        labelKey: 'nav.egress',
        icon: CircleDot,
        permission: 'egress:read',
      },
      {
        to: '/p/$project/recordings',
        labelKey: 'nav.recordings',
        icon: Film,
        permission: 'recordings:read',
      },
      {
        to: '/p/$project/ingress',
        labelKey: 'nav.ingress',
        icon: Radio,
        permission: 'ingress:read',
      },
    ],
  },
  {
    groupKey: 'nav.telephony',
    items: [
      {
        to: '/p/$project/telephony',
        labelKey: 'nav.sip',
        icon: Phone,
        permission: 'sip:read',
      },
      {
        to: '/p/$project/agents',
        labelKey: 'nav.agents',
        icon: Bot,
        permission: 'agents:read',
      },
    ],
  },
  {
    groupKey: 'nav.developer',
    items: [
      {
        to: '/p/$project/tokens',
        labelKey: 'nav.tokens',
        icon: KeyRound,
        permission: 'tokens:create',
      },
      {
        to: '/p/$project/playground',
        labelKey: 'nav.playground',
        icon: FlaskConical,
        permission: 'tokens:create',
      },
      {
        to: '/p/$project/webhooks',
        labelKey: 'nav.webhooks',
        icon: Webhook,
        permission: 'webhooks:read',
      },
      {
        to: '/p/$project/flows',
        labelKey: 'nav.flows',
        icon: GitBranch,
        permission: 'flows:read',
      },
      {
        to: '/p/$project/mcp',
        labelKey: 'nav.mcp',
        icon: PlugZap,
        permission: 'rooms:read',
      },
    ],
  },
  {
    groupKey: 'nav.admin',
    items: [
      {
        to: '/p/$project/storage',
        labelKey: 'nav.storage',
        icon: HardDrive,
        permission: 'project:settings',
      },
      {
        to: '/p/$project/audit',
        labelKey: 'nav.audit',
        icon: ScrollText,
        permission: 'audit:read',
      },
      {
        to: '/p/$project/automations',
        labelKey: 'nav.automations',
        icon: Workflow,
        permission: 'automations:read',
      },
      {
        to: '/p/$project/alerts',
        labelKey: 'nav.alerts',
        icon: Bell,
        permission: 'alerts:read',
      },
      {
        to: '/p/$project/settings',
        labelKey: 'nav.settings',
        icon: Settings,
        permission: 'project:settings',
      },
    ],
  },
];

const menuItem =
  'flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-accent-subtle';
const menuContent =
  'z-50 min-w-48 rounded-[var(--radius-card)] border border-border bg-surface-3 p-1 shadow-lg';

function ProjectSwitcher({ project }: { project: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const current = me.projects.find((p) => p.slug === project);
  if (me.projects.length <= 1) {
    return <span className="font-medium">{current?.name ?? project}</span>;
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" aria-label={`${t('top.project')}: ${current?.name ?? project}`}>
          {current?.name ?? project}
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menuContent} align="start">
          <DropdownMenu.Label className="px-2 py-1 text-[12px] text-muted">
            {t('top.project')}
          </DropdownMenu.Label>
          {me.projects.map((p) => (
            <DropdownMenu.Item
              key={p.slug}
              className={menuItem}
              onSelect={() =>
                void navigate({ to: '/p/$project/rooms', params: { project: p.slug } })
              }
            >
              <Check aria-hidden className={`size-4 ${p.slug === project ? '' : 'invisible'}`} />
              {p.name}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ConnectionBadge({ project }: { project: string }) {
  const { t } = useTranslation();
  const p = useProjectSummary(project);
  if (!p) return null;
  const s = p.connection.status;
  return (
    <span title={p.connection.lastWebhookAt ?? undefined}>
      <StatusBadge status={s === 'ok' ? 'ok' : s === 'unreachable' ? 'error' : 'info'}>
        <bdi dir="ltr">{p.connection.name}</bdi>
        <span className="sr-only">
          {' '}
          {t(
            s === 'ok'
              ? 'connection.ok'
              : s === 'unreachable'
                ? 'connection.unreachable'
                : 'connection.unknown',
          )}
        </span>
      </StatusBadge>
    </span>
  );
}

function PreferencesMenus() {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<ThemePref>(getThemePref);
  const resolvedDark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const toggleLightDark = () => {
    const next: ThemePref = resolvedDark ? 'light' : 'dark';
    setThemePref(next);
    setTheme(next);
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={resolvedDark ? t('theme.switchLight') : t('theme.switchDark')}
        title={resolvedDark ? t('theme.switchLight') : t('theme.switchDark')}
        onClick={toggleLightDark}
      >
        {resolvedDark ? (
          <Sun aria-hidden className="size-5" />
        ) : (
          <Moon aria-hidden className="size-5" />
        )}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('top.language')}>
            <Languages aria-hidden className="size-5" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className={menuContent} align="end">
            <DropdownMenu.RadioGroup
              value={i18n.language}
              onValueChange={(v) => setLang(v as Lang)}
            >
              {LANGS.map((l) => (
                <DropdownMenu.RadioItem key={l} value={l} className={menuItem} lang={l}>
                  <DropdownMenu.ItemIndicator>
                    <Check aria-hidden className="size-4" />
                  </DropdownMenu.ItemIndicator>
                  {t(`lang.${l}`)}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${t('top.theme')}: ${t(`theme.${theme}`)}`}
          >
            <Contrast aria-hidden className="size-5" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className={menuContent} align="end">
            <DropdownMenu.RadioGroup
              value={theme}
              onValueChange={(v) => {
                setThemePref(v as ThemePref);
                setTheme(v as ThemePref);
              }}
            >
              {THEMES.map((th) => (
                <DropdownMenu.RadioItem key={th} value={th} className={menuItem}>
                  <DropdownMenu.ItemIndicator>
                    <Check aria-hidden className="size-4" />
                  </DropdownMenu.ItemIndicator>
                  {t(`theme.${th}`)}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}

function UserMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const initials = me.name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`${t('top.account')}: ${me.name}`}
          className="inline-flex size-8 items-center justify-center rounded-full bg-accent-subtle font-medium text-accent"
        >
          {initials}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menuContent} align="end">
          <div className="px-2 py-1.5">
            <p className="font-medium">{me.name}</p>
            {me.email ? (
              <p className="text-[12px] text-muted">
                <bdi dir="ltr">{me.email}</bdi>
              </p>
            ) : null}
            <p className="mt-1 text-[12px] text-muted">
              {t('user.roles')}
              {t('common.colon')}
              <bdi dir="ltr">{me.roles.join(', ')}</bdi>
            </p>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          {me.isPlatformAdmin ? (
            <DropdownMenu.Item
              className={menuItem}
              onSelect={() => void navigate({ to: '/platform' })}
            >
              {t('user.platform')}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Item className={menuItem} onSelect={() => void logout()}>
            <LogOut aria-hidden className="size-4 rtl:-scale-x-100" />
            {t('user.logout')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function LiveRoomCount({ project }: { project: string }) {
  const { t } = useTranslation();
  const can = useCan('rooms:read');
  const rooms = useRooms(project);
  const data = can ? rooms.data : undefined;
  if (!data) return null;
  return (
    <span
      className="ms-auto rounded-full bg-surface-3 px-1.5 text-[12px] tabular-nums text-muted"
      aria-label={t('nav.roomsCount', { count: data.length })}
    >
      {data.length}
    </span>
  );
}

function Sidebar({ project, collapsed }: { project: string; collapsed: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  return (
    <nav aria-label={t('nav.label')} className="flex flex-col gap-4 p-3">
      {NAV.map((group) => {
        const items = group.items.filter((i) => me.permissions.includes(i.permission));
        if (items.length === 0) return null;
        return (
          <div key={group.groupKey}>
            {!collapsed ? (
              <p className="mb-1 px-2 text-[12px] font-medium uppercase tracking-wide text-muted">
                {t(group.groupKey)}
              </p>
            ) : null}
            <ul className="flex flex-col gap-0.5">
              {items.map((i) => (
                <li key={i.to}>
                  <Link
                    to={i.to}
                    params={{ project }}
                    aria-label={collapsed ? t(i.labelKey) : undefined}
                    title={collapsed ? t(i.labelKey) : undefined}
                    className={`relative flex h-9 items-center gap-2.5 rounded-[var(--radius-control)] text-[13.5px] text-text transition-colors duration-100 hover:bg-surface-2 data-[status=active]:bg-surface-2 data-[status=active]:font-medium data-[status=active]:text-accent data-[status=active]:before:absolute data-[status=active]:before:inset-y-1.5 data-[status=active]:before:start-0 data-[status=active]:before:w-0.5 data-[status=active]:before:rounded-full data-[status=active]:before:bg-accent ${collapsed ? 'justify-center px-0' : 'px-2.5'}`}
                  >
                    <i.icon aria-hidden className="size-5 shrink-0" />
                    {!collapsed ? (
                      <>
                        <span>{t(i.labelKey)}</span>
                        {i.to === '/p/$project/rooms' ? <LiveRoomCount project={project} /> : null}
                      </>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/** doc/06 §2.14 + WCAG 2.2.1: warn 2 minutes before the idle timeout and let the user extend it. */
function SessionExpiryWarning() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const now = useNow(15_000);
  const [lastActivity, setLastActivity] = useState(() => Date.now());
  useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        if (e.type === 'updated' && e.action.type === 'success') setLastActivity(Date.now());
      }),
    [qc],
  );
  const IDLE_MS = 30 * 60_000;
  const open = now - lastActivity > IDLE_MS - 2 * 60_000;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={() => {}}
      title={t('system.expiringTitle')}
      actions={
        <Button
          variant="primary"
          onClick={() => void qc.fetchQuery({ queryKey: ['me'], queryFn: getMe, staleTime: 0 })}
        >
          {t('system.staySignedIn')}
        </Button>
      }
    >
      <p>{t('system.expiringBody')}</p>
    </ConfirmDialog>
  );
}

/** The palette's "go to" entries are the sidebar entries (same permissions). */
function PaletteForProject({ project }: { project: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pages = NAV.flatMap((g) =>
    g.items.map((i) => ({
      id: `page:${i.to}`,
      label: t(i.labelKey),
      group: t(g.groupKey),
      permission: i.permission,
      run: () => void navigate({ to: i.to, params: { project } }),
    })),
  );
  return <CommandPalette project={project} pages={pages} />;
}

export function AppShell({ project, children }: { project: string; children: ReactNode }) {
  const { t } = useTranslation();
  const summary = useProjectSummary(project);
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('lkc.sidebar') === 'collapsed',
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const toggle = () => {
    localStorage.setItem('lkc.sidebar', collapsed ? 'open' : 'collapsed');
    setCollapsed(!collapsed);
  };
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface-3 focus:p-2"
      >
        {t('app.skipToContent')}
      </a>
      <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-border bg-surface-1 px-4">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label={t('nav.openMenu')}
          aria-expanded={mobileOpen}
          onClick={() => setMobileOpen(!mobileOpen)}
        >
          <Menu aria-hidden className="size-5" />
        </Button>
        <Logo />
        <span className="hidden font-semibold sm:inline">{t('app.name')}</span>
        <ProjectSwitcher project={project} />
        <ConnectionBadge project={project} />
        <div className="ms-auto flex items-center gap-1">
          <PaletteForProject project={project} />
          <ShortcutsSheet />
          <PreferencesMenus />
          <UserMenu />
        </div>
      </header>
      {summary?.connection.status === 'unreachable' ? (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-border bg-warn-subtle px-4 py-2 text-warn"
        >
          <AlertTriangle aria-hidden className="size-4" />
          {t('connection.down', { name: summary.connection.name })}
        </div>
      ) : null}
      <div className="flex flex-1">
        <aside
          className={`${mobileOpen ? 'block' : 'hidden'} md:block shrink-0 border-e border-border bg-surface-1 ${collapsed ? 'md:w-16' : 'md:w-60'}`}
        >
          <Sidebar project={project} collapsed={collapsed} />
          <div className="hidden p-3 md:block">
            <Button
              variant="ghost"
              size="sm"
              className={collapsed ? 'w-full justify-center' : ''}
              onClick={toggle}
              aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
            >
              {collapsed ? (
                <PanelLeftOpen aria-hidden className="size-5 rtl:-scale-x-100" />
              ) : (
                <PanelLeftClose aria-hidden className="size-5 rtl:-scale-x-100" />
              )}
              {!collapsed ? t('nav.collapse') : null}
            </Button>
          </div>
        </aside>
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 bg-bg p-4 md:p-6">
          <div className="mx-auto w-full max-w-[90rem]">{children}</div>
        </main>
      </div>
      <SessionExpiryWarning />
    </div>
  );
}
