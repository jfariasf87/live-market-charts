// Who is signed in, and where a visitor goes: to setup while no password is set (the first run),
// else to sign in, coming back afterwards to the page they asked for. The session and the setup
// status are queries, so the frame, the pages and a sign-out read the same answer.

import type { Session, SetupStatus } from '@md/protocol/auth';
import { API_ROUTES } from '@md/protocol/rest';
import type { QueryClient } from '@tanstack/react-query';
import { redirect } from 'react-router';
import { type ApiClient, isApiFailure } from '../api/client.ts';

export const SESSION_KEY = ['auth', 'session'] as const;
export const SETUP_KEY = ['auth', 'setup'] as const;

/** The signed-in session; fails with `unauthenticated` without one. */
export function sessionQuery(api: ApiClient) {
  return {
    queryKey: SESSION_KEY,
    queryFn: ({ signal }: { readonly signal: AbortSignal }): Promise<Session> =>
      api.call(API_ROUTES.auth.session, {}, { signal, probe: true }),
    retry: false,
  } as const;
}

/** Whether first-run setup is still to do. */
export function setupQuery(api: ApiClient) {
  return {
    queryKey: SETUP_KEY,
    queryFn: ({ signal }: { readonly signal: AbortSignal }): Promise<SetupStatus> =>
      api.call(API_ROUTES.auth.setupStatus, {}, { signal }),
  } as const;
}

/** The pages that sign in, which a sign-in never returns to. */
const AUTH_PATHS = ['/login', '/setup'];

/**
 * Where to go after signing in: `next` when it is a page of this app (a path, not another site,
 * not a sign-in page), else the home page.
 */
export function safeNext(next: string | null): string {
  if (next === null || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return '/';
  }
  const path = next.split(/[?#]/)[0] ?? '/';
  return AUTH_PATHS.includes(path) ? '/' : next;
}

/** The sign-in page, asked to come back to `from` (a path with its query). */
export function loginPath(from: string): string {
  const next = safeNext(from);
  return next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`;
}

/** The signed-in session, or `null` when there is none; any other failure is thrown. */
async function currentSession(api: ApiClient, queryClient: QueryClient): Promise<Session | null> {
  try {
    return await queryClient.ensureQueryData(sessionQuery(api));
  } catch (error) {
    if (isApiFailure(error, 'unauthenticated')) return null;
    throw error;
  }
}

/** The loaders of the sign-in pages and the signed-in frame. */
export function authLoaders(api: ApiClient, queryClient: QueryClient) {
  return {
    /** The frame: signed in, or off to sign in to come back here (sign-in sends a first run on). */
    async frame({ request }: { readonly request: Request }): Promise<null> {
      if ((await currentSession(api, queryClient)) !== null) return null;
      const url = new URL(request.url);
      throw redirect(loginPath(`${url.pathname}${url.search}`));
    },
    /** Sign in: first-run setup while it is to do, and no sign-in for the signed in. */
    async login({ request }: { readonly request: Request }): Promise<null> {
      const status = await queryClient.fetchQuery(setupQuery(api));
      if (status.needsSetup) throw redirect('/setup');
      if ((await currentSession(api, queryClient)) !== null) {
        throw redirect(safeNext(new URL(request.url).searchParams.get('next')));
      }
      return null;
    },
    /** Setup: only while no password is set. */
    async setup(): Promise<null> {
      const status = await queryClient.fetchQuery(setupQuery(api));
      if (!status.needsSetup) throw redirect('/login');
      return null;
    },
  };
}

/** Holds the session a sign-in or setup answered with, so the frame opens without asking again. */
export function signedIn(queryClient: QueryClient, session: Session): void {
  queryClient.setQueryData(SETUP_KEY, {
    needsSetup: false,
    needsCode: false,
  } satisfies SetupStatus);
  queryClient.setQueryData(SESSION_KEY, session);
}

/** Forgets everything the signed-in app held: nothing of it shows to whoever signs in next. */
export function signedOut(queryClient: QueryClient): void {
  queryClient.cancelQueries();
  queryClient.removeQueries();
}
