// What the settings page asks the server besides the settings document: sessions, connector
// health/toggles, and write-only provider API key states.
import { API_ROUTES } from '@md/protocol/rest';
import { queryOptions } from '@tanstack/react-query';
import type { ApiClient } from '../../api/client.ts';

export const SESSIONS_KEY = ['auth', 'sessions'] as const;
export const PROVIDERS_KEY = ['market', 'providers'] as const;
export const PROVIDER_KEYS_KEY = ['market', 'provider-keys'] as const;

export function sessionsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: SESSIONS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.auth.sessions, {}, { signal }),
  });
}

export function providersQuery(api: ApiClient) {
  return queryOptions({
    queryKey: PROVIDERS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.market.providers, {}, { signal }),
  });
}

export function providerKeysQuery(api: ApiClient) {
  return queryOptions({
    queryKey: PROVIDER_KEYS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.market.providerKeys, {}, { signal }),
  });
}
