// The app: its services, the query cache, the active language and the router, together.
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import { type CatalogLoader, I18nProvider } from '../i18n/index.ts';
import type { AppRouter } from './router.tsx';
import { type Services, ServicesProvider } from './services.tsx';
import { useAppStore } from './store.ts';

export interface AppProps {
  readonly services: Services;
  readonly router: AppRouter;
  /** The catalogs the app speaks from; default the personal app's own. */
  readonly catalogs?: CatalogLoader;
}

/** The app. */
export function App({ services, router, catalogs }: AppProps) {
  const language = useAppStore((state) => state.language);
  return (
    <I18nProvider setting={language} {...(catalogs === undefined ? {} : { catalogs })}>
      <ServicesProvider services={services}>
        <QueryClientProvider client={services.queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ServicesProvider>
    </I18nProvider>
  );
}
