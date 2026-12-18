// The app's routes: setup and sign-in outside, everything else inside the signed-in frame, where
// each feature adds its pages. The loaders send a visitor where they belong before a page shows.
// An app without accounts has neither the sign-in pages nor the loaders, and may add pages of its
// own outside the frame.
import { createBrowserRouter, type RouteObject } from 'react-router';
import { LoginPage } from '../auth/LoginPage.tsx';
import { SetupPage } from '../auth/SetupPage.tsx';
import { authLoaders } from '../auth/session.ts';
import { Frame } from './Frame.tsx';
import type { Feature } from './feature.ts';
import { Home, NotFound, RouteError } from './pages.tsx';
import type { Services } from './services.tsx';

/** How the shell is put together beyond its features. */
export interface ShellOptions {
  /**
   * Accounts: the setup and sign-in pages, the frame's session check and Sign out. Default
   * `true`; without, every page opens to anyone (the online site's visitors).
   */
  readonly session?: boolean;
  /** Pages of their own outside the frame, with no navigation around them. */
  readonly pages?: readonly RouteObject[];
}

/** The routes of the app with `features`. */
export function appRoutes(
  services: Services,
  features: readonly Feature[],
  shell: ShellOptions = {},
): RouteObject[] {
  const session = shell.session ?? true;
  const loaders = session ? authLoaders(services.api, services.queryClient) : null;
  return [
    ...(loaders === null
      ? []
      : [
          {
            path: '/setup',
            loader: loaders.setup,
            Component: SetupPage,
            ErrorBoundary: RouteError,
          },
          {
            path: '/login',
            loader: loaders.login,
            Component: LoginPage,
            ErrorBoundary: RouteError,
          },
        ]),
    ...(shell.pages ?? []).map((page) => ({ ErrorBoundary: RouteError, ...page })),
    {
      path: '/',
      ...(loaders === null ? {} : { loader: loaders.frame }),
      element: <Frame features={features} session={session} />,
      ErrorBoundary: RouteError,
      children: [
        { index: true, element: <Home features={features} /> },
        ...features.flatMap((feature) => feature.routes ?? []),
        { path: '*', Component: NotFound },
      ],
    },
  ];
}

/** The router of the page. */
export function createAppRouter(
  services: Services,
  features: readonly Feature[],
  shell: ShellOptions = {},
) {
  return createBrowserRouter(appRoutes(services, features, shell));
}

export type AppRouter = ReturnType<typeof createAppRouter>;
