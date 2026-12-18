// The page's start: the remembered theme before anything paints, the REST client and the query
// cache, the router over every feature found, and the app mounted in #root. A request that finds
// the session gone sends the person to sign in, to come back where they were.
import './styles/app.css';
import { QueryClient } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiClient, isApiFailure } from './api/client.ts';
import { App } from './app/App.tsx';
import { appFeatures } from './app/features.ts';
import { createAppRouter } from './app/router.tsx';
import { prepareApp } from './app/settings.ts';
import { useAppStore } from './app/store.ts';
import { loginPath, signedOut } from './auth/session.ts';

useAppStore.getState().setTheme(useAppStore.getState().theme);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A problem the server answered with is its answer; only the network is worth a retry.
      retry: (count, error) => count < 2 && isApiFailure(error) && error.kind === 'network',
      refetchOnWindowFocus: false,
    },
  },
});

let router: ReturnType<typeof createAppRouter> | null = null;
const api = new ApiClient({
  onUnauthenticated: () => {
    signedOut(queryClient);
    const { pathname, search } = globalThis.location;
    if (pathname !== '/login' && pathname !== '/setup') {
      void router?.navigate(loginPath(`${pathname}${search}`), { replace: true });
    }
  },
});
const services = { api, queryClient };
await prepareApp(services);
router = createAppRouter(services, appFeatures());

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root.');
createRoot(root).render(
  <StrictMode>
    <App services={services} router={router} />
  </StrictMode>,
);
