import {
  Navigate,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { z } from 'zod';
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
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
