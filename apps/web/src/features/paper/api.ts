// What the paper trading panel asks the server, and how it says a failure: the queries of the
// accounts, the book and the histories (paged newest first), the keys they are cached under, and
// the words a refused call is shown with.
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import { queryOptions } from '@tanstack/react-query';
import { type ApiClient, isApiFailure } from '../../api/client.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';

/** Everything paper trading caches is under this key, so one invalidation refreshes it all. */
export const PAPER_KEY = ['paper'] as const;
export const ACCOUNTS_KEY = [...PAPER_KEY, 'accounts'] as const;

/** How often an open panel asks for the book again: fills come with no push message. */
export const POLL_MS = 2_000;

/** How many rows of a history the panel shows. */
export const HISTORY_ROWS = 50;

export function accountsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ACCOUNTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.paper.accounts, {}, { signal }),
  });
}

export function accountStateQuery(api: ApiClient, accountId: EntityId) {
  return queryOptions({
    queryKey: [...PAPER_KEY, 'account', accountId] as const,
    queryFn: ({ signal }) =>
      api.call(API_ROUTES.paper.account, { params: { id: accountId } }, { signal }),
  });
}

export function ordersQuery(api: ApiClient, accountId: EntityId) {
  return queryOptions({
    queryKey: [...PAPER_KEY, 'orders', accountId] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.paper.orders,
        { params: { id: accountId }, query: { limit: HISTORY_ROWS } },
        { signal },
      ),
  });
}

export function fillsQuery(api: ApiClient, accountId: EntityId) {
  return queryOptions({
    queryKey: [...PAPER_KEY, 'fills', accountId] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.paper.fills,
        { params: { id: accountId }, query: { limit: HISTORY_ROWS } },
        { signal },
      ),
  });
}

export function tradesQuery(api: ApiClient, accountId: EntityId) {
  return queryOptions({
    queryKey: [...PAPER_KEY, 'trades', accountId] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.paper.trades,
        { params: { id: accountId }, query: { limit: HISTORY_ROWS } },
        { signal },
      ),
  });
}

/** What to tell the person about a call that failed. */
export function failureMessage(error: unknown, m: Messages = en): string {
  if (isApiFailure(error, 'revision_conflict')) {
    return m.paper.revisionConflict;
  }
  return describeError(error, m);
}
