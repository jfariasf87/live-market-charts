// What every part of the app reaches the server through: the REST client and the query cache,
// made once at start (`main.tsx`) or by a test, and handed down by context.
import type { QueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext } from 'react';
import type { ApiClient } from '../api/client.ts';
import type { SocketOptions } from '../ws/socket.ts';
import type { AppExtensions } from './extensions.ts';
import type { LayoutLimits } from './limits.ts';

/** The app's services. */
export interface Services {
  readonly api: ApiClient;
  readonly queryClient: QueryClient;
  /** How the live socket is made: a test hands a fake WebSocket and timers. */
  readonly socket?: SocketOptions;
  /** How much a layout holds beyond the protocol's bounds; default no more limit. */
  readonly limits?: LayoutLimits;
  /** What the app adds to the features or takes from them; default nothing. */
  readonly extensions?: AppExtensions;
}

const ServicesContext = createContext<Services | null>(null);

/** Hands `services` to everything inside. */
export function ServicesProvider({
  services,
  children,
}: {
  readonly services: Services;
  readonly children: ReactNode;
}) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

/** The app's services; only inside `ServicesProvider`. */
export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error('useServices needs a ServicesProvider above it.');
  return services;
}

/** The app's services, or `null` outside `ServicesProvider` (a part rendered on its own). */
export function useOptionalServices(): Services | null {
  return useContext(ServicesContext);
}

/** The REST client. */
export function useApi(): ApiClient {
  return useServices().api;
}
