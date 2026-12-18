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

const rootRoute = createRootRoute({ component: Outlet, notFoundComponent: NotFound });

/** `/` → the first project's rooms, or the "no projects" page (doc/06 §2.14). */
function Home() {
  const me = useMe();
  const first = me.projects[0];
  if (!first) return <NoProjects sub={me.sub} />;
  return <Navigate to="/p/$project/rooms" params={{ project: first.slug }} replace />;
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
    return <Navigate to="/p/$project/rooms" params={{ project }} replace />;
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

const routeTree = rootRoute.addChildren([
  indexRoute,
  projectRoute.addChildren([projectIndexRoute, roomsRoute, roomRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
