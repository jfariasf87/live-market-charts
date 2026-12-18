// Ported from DegenView src/ui/chart/symbol_picker/search.rs (`SymbolSearch`, `DEBOUNCE`,
// `ask_now`, `edited`) (GPL-3.0-only).
// What the picker asks the server: grouped search queries (scope, q, venue, country, kind),
// live connector status (so an all-off tab links straight to Settings ▸ Connectors), and watchlists.
import type { SourceId } from '@md/protocol/base';
import type { SearchInstrumentFilter, SearchScope } from '@md/protocol/market';
import { API_ROUTES } from '@md/protocol/rest';
import { queryOptions } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import type { Timer } from '../../ws/socket.ts';
import { SEARCH_SCOPE } from './scope.ts';

/** How long the box waits after a keystroke before it asks (`DEBOUNCE`). */
export const DEBOUNCE_MS = 220;

/** How long an answer is used again before it is asked for anew. */
const ANSWER_FRESH_MS = 60_000;

export function searchKey(text: string): string {
  return text.trim().toLowerCase();
}

export interface SearchFilterParams {
  readonly scope?: SearchScope;
  readonly country?: string | null;
  readonly kind?: SearchInstrumentFilter | null;
}

/** The search for `q` on `source` and optional scope/country/kind filters. */
export function searchOptions(
  api: ApiClient,
  q: string,
  source: SourceId | null,
  filters: SearchFilterParams = {},
) {
  const scope = filters.scope ?? SEARCH_SCOPE;
  const country = filters.country ?? null;
  const kind = filters.kind ?? null;
  return queryOptions({
    queryKey: ['symbol-search', 'search', scope, q, source, country, kind] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.market.search,
        {
          query: {
            scope,
            ...(q === '' ? {} : { q }),
            ...(source === null ? {} : { source }),
            ...(country === null ? {} : { country }),
            ...(kind === null ? {} : { kind }),
          },
        },
        { signal },
      ),
    staleTime: ANSWER_FRESH_MS,
    retry: false,
  });
}

/** Live connector statuses so the picker knows if all connectors for a tab are disabled. */
export function providersStatusOptions(api: ApiClient) {
  return queryOptions({
    queryKey: ['market', 'providers'] as const,
    queryFn: ({ signal }) => api.call(API_ROUTES.market.providers, {}, { signal }),
    staleTime: 10_000,
    retry: false,
  });
}

/** The person's watchlists, for the Watchlists tab: read again each time the tab shows. */
export function watchlistsOptions(api: ApiClient) {
  return queryOptions({
    queryKey: ['symbol-search', 'watchlists'] as const,
    queryFn: ({ signal }) => api.call(API_ROUTES.watchlist.list, {}, { signal }),
    staleTime: 0,
    retry: false,
  });
}

export function useDebouncedText(
  value: string,
  timer: Timer,
): { readonly asked: string; askNow(now?: string): void } {
  const [asked, setAsked] = useState(value);
  useEffect(() => {
    if (asked === value) return undefined;
    return timer(DEBOUNCE_MS, () => setAsked(value));
  }, [asked, value, timer]);
  const askNow = useCallback((now: string = value) => setAsked(now), [value]);
  return { asked, askNow };
}
