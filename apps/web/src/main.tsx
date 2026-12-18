import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { Tooltip } from 'radix-ui';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles/app.css';
import './i18n';
import { ApiError, getMe, loginUrl, setCsrfToken, setUnauthenticatedHandler } from './lib/api';
import { MeProvider } from './lib/session';
import { watchSystemTheme } from './lib/theme';
import { router } from './router';
import { Toaster } from './components/ui/Toaster';
import { ErrorState, Skeleton } from './components/ui/states';
import { SessionExpired } from './features/shell/SystemPages';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
    },
  },
});

/** Loads /me once; a first visit without a session goes straight to Keycloak. */
function App() {
  const [expired, setExpired] = useState(false);
  const me = useQuery({ queryKey: ['me'], queryFn: getMe, refetchInterval: 60_000 });

  useEffect(() => watchSystemTheme(), []);
  useEffect(() => setUnauthenticatedHandler(() => setExpired(true)), []);
  useEffect(() => {
    if (me.data) setCsrfToken(me.data.csrfToken);
  }, [me.data]);

  if (me.isError && me.error instanceof ApiError && me.error.status === 401 && !me.data) {
    window.location.assign(loginUrl());
    return null;
  }
  if (expired) return <SessionExpired />;
  if (me.isPending) return <Skeleton rows={6} />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  return (
    <MeProvider me={me.data}>
      <RouterProvider router={router} />
    </MeProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={300}>
        <Toaster>
          <App />
        </Toaster>
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);
