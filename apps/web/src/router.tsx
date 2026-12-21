import {
  Navigate,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { z } from 'zod';
import { Skeleton } from './components/ui/states';
import { useMe } from './lib/session';
import { AppShell } from './features/shell/AppShell';
import { NoProjects, NotFound } from './features/shell/SystemPages';
import { RoomsPage } from './features/rooms/RoomsPage';
import { RoomPage } from './features/rooms/RoomPage';
import { SessionsPage } from './features/history/SessionsPage';
import { PlatformPage } from './features/platform/PlatformPage';
import { OverviewPage } from './features/overview/OverviewPage';
import { WhereIsPage } from './features/whereis/WhereIsPage';
import { AuditPage } from './features/audit/AuditPage';
import { SessionPage } from './features/history/SessionPage';
import { EgressPage } from './features/media/EgressPage';
import { RecordingsPage } from './features/media/RecordingsPage';
import { IngressPage } from './features/media/IngressPage';
import { StoragePage } from './features/media/StoragePage';
import { TokensPage } from './features/media/TokensPage';
import { WebhooksPage } from './features/media/WebhooksPage';
import { TelephonyPage } from './features/ops/TelephonyPage';
import { AgentsPage } from './features/ops/AgentsPage';
import { EventLogPage } from './features/ops/EventLogPage';
import { SettingsPage } from './features/ops/SettingsPage';
import { AutomationsPage } from './features/phase3/AutomationsPage';
import { AlertsPage } from './features/phase3/AlertsPage';
import { McpPage } from './features/phase3/McpPage';
import { FlowsPage } from './features/flows/FlowsPage';

const rootRoute = createRootRoute({ component: Outlet, notFoundComponent: NotFound });

/** `/` → the first project's rooms, or the "no projects" page (doc/06 §2.14). */
function Home() {
  const me = useMe();
  const first = me.projects[0];
  if (!first) return <NoProjects sub={me.sub} />;
  return <Navigate to="/p/$project/overview" params={{ project: first.slug }} replace />;
}
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Home });

/** Non-member projects render 404 (the API also answers 404, doc/02 §7). */
function ProjectLayout() {
  const me = useMe();
  const { project } = projectRoute.useParams();
  if (!me.projects.some((p) => p.slug === project)) return <NotFound />;
  return (
    <AppShell project={project}>
      <Outlet />
    </AppShell>
  );
}
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/p/$project',
  component: ProjectLayout,
});

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/',
  component: function ProjectIndex() {
    const { project } = projectRoute.useParams();
    return <Navigate to="/p/$project/overview" params={{ project }} replace />;
  },
});
const overviewRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/overview',
  component: function Overview() {
    const { project } = projectRoute.useParams();
    return <OverviewPage project={project} />;
  },
});

const roomsSearch = z.object({ q: z.string().optional().catch(undefined) });
const roomsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/rooms',
  validateSearch: roomsSearch,
  component: function Rooms() {
    const { project } = projectRoute.useParams();
    const { q } = roomsRoute.useSearch();
    return <RoomsPage project={project} q={q ?? ''} />;
  },
});

const roomSearch = z.object({
  tab: z.enum(['participants', 'metadata']).optional().catch(undefined),
});
const roomRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/rooms/$room',
  validateSearch: roomSearch,
  component: function Room() {
    const { project, room } = roomRoute.useParams();
    const { tab } = roomRoute.useSearch();
    return <RoomPage project={project} room={room} tab={tab ?? 'participants'} />;
  },
});

const sessionsSearch = z.object({
  range: z.enum(['24h', '7d', '30d', 'all']).catch('7d').default('7d'),
  room: z.string().catch('').default(''),
  identity: z.string().catch('').default(''),
  has: z.enum(['', 'recording', 'sip', 'agent']).catch('').default(''),
});
const sessionsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/sessions',
  validateSearch: sessionsSearch,
  component: function Sessions() {
    const { project } = projectRoute.useParams();
    return <SessionsPage project={project} filters={sessionsRoute.useSearch()} />;
  },
});
const sessionRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/sessions/$id',
  component: function Session() {
    const { project, id } = sessionRoute.useParams();
    return <SessionPage project={project} id={id} />;
  },
});

const whereIsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/whereis',
  component: function WhereIs() {
    const { project } = projectRoute.useParams();
    return <WhereIsPage project={project} />;
  },
});
const auditSearch = z.object({
  range: z.enum(['24h', '7d', '30d', 'all']).catch('7d').default('7d'),
  actor: z.string().catch('').default(''),
  action: z.string().catch('').default(''),
  result: z.enum(['', 'success', 'denied', 'error']).catch('').default(''),
});
const auditRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/audit',
  validateSearch: auditSearch,
  component: function Audit() {
    const { project } = projectRoute.useParams();
    return <AuditPage project={project} filters={auditRoute.useSearch()} />;
  },
});

const egressRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/egress',
  validateSearch: z.object({ tab: z.enum(['active', 'ended']).catch('active').default('active') }),
  component: function Egress() {
    const { project } = projectRoute.useParams();
    return <EgressPage project={project} tab={egressRoute.useSearch().tab} />;
  },
});
const recordingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/recordings',
  validateSearch: z.object({ room: z.string().catch('').default('') }),
  component: function Recordings() {
    const { project } = projectRoute.useParams();
    const { room } = recordingsRoute.useSearch();
    return <RecordingsPage key={room} project={project} room={room} />;
  },
});
const ingressRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/ingress',
  component: function Ingress() {
    const { project } = projectRoute.useParams();
    return <IngressPage project={project} />;
  },
});
const storageRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/storage',
  component: function Storage() {
    const { project } = projectRoute.useParams();
    return <StoragePage project={project} />;
  },
});
const tokensRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/tokens',
  component: function Tokens() {
    const { project } = projectRoute.useParams();
    return <TokensPage project={project} />;
  },
});
/** livekit-client is large: load it only when the Playground opens. */
const PlaygroundPage = lazy(() =>
  import('./features/media/PlaygroundPage').then((m) => ({ default: m.PlaygroundPage })),
);
const playgroundRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/playground',
  validateSearch: z.object({ room: z.string().catch('').default('') }),
  component: function Playground() {
    const { project } = projectRoute.useParams();
    return (
      <Suspense fallback={<Skeleton />}>
        <PlaygroundPage project={project} room={playgroundRoute.useSearch().room} />
      </Suspense>
    );
  },
});
const webhooksRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/webhooks',
  component: function Webhooks() {
    const { project } = projectRoute.useParams();
    return <WebhooksPage project={project} />;
  },
});

const telephonyRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/telephony',
  component: function Telephony() {
    const { project } = projectRoute.useParams();
    return <TelephonyPage project={project} />;
  },
});
const agentsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/agents',
  component: function Agents() {
    const { project } = projectRoute.useParams();
    return <AgentsPage project={project} />;
  },
});
const eventsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/events',
  component: function Events() {
    const { project } = projectRoute.useParams();
    return <EventLogPage project={project} />;
  },
});
const automationsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/automations',
  component: function Automations() {
    const { project } = projectRoute.useParams();
    return <AutomationsPage project={project} />;
  },
});
const alertsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/alerts',
  component: function Alerts() {
    const { project } = projectRoute.useParams();
    return <AlertsPage project={project} />;
  },
});
const flowsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/flows',
  component: function Flows() {
    const { project } = projectRoute.useParams();
    return <FlowsPage project={project} />;
  },
});
const mcpRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/mcp',
  component: function Mcp() {
    const { project } = projectRoute.useParams();
    return <McpPage project={project} />;
  },
});
const settingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/settings',
  component: function Settings() {
    const { project } = projectRoute.useParams();
    return <SettingsPage project={project} />;
  },
});

const platformRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/platform',
  component: PlatformPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  platformRoute,
  projectRoute.addChildren([
    projectIndexRoute,
    overviewRoute,
    roomsRoute,
    roomRoute,
    sessionsRoute,
    sessionRoute,
    whereIsRoute,
    auditRoute,
    egressRoute,
    recordingsRoute,
    ingressRoute,
    storageRoute,
    tokensRoute,
    playgroundRoute,
    webhooksRoute,
    telephonyRoute,
    agentsRoute,
    eventsRoute,
    automationsRoute,
    alertsRoute,
    flowsRoute,
    mcpRoute,
    settingsRoute,
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
