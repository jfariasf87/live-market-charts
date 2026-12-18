// What the portfolio page asks the server, the keys its answers are cached under, how a failure is
// said, and the seams a test replaces (saving a file).
import type { EntityId } from '@md/protocol/base';
import type {
  PortfolioCurrency,
  PortfolioHistoryRange,
  PortfolioSelection,
  PortfolioTransactionType,
} from '@md/protocol/portfolio';
import { API_ROUTES, type TextFile } from '@md/protocol/rest';
import { queryOptions } from '@tanstack/react-query';
import { type ApiClient, isApiFailure } from '../../api/client.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';

/** Everything the page caches is under this key: one invalidation after a write refreshes it all. */
export const PORTFOLIO_KEY = ['portfolio'] as const;

/** How often the valuation is asked again while the page is open; the server revalues every 2 s. */
export const REFRESH_MS = 5_000;

/** What the page is made with, which a test replaces. */
export interface PortfolioSeams {
  /** Hands `file` to the person to save. Default: the browser's download. */
  readonly download?: (file: TextFile) => void;
  /** The zone dates are shown and the history's days are counted in. Default: the browser's. */
  readonly timeZone?: string;
}

export function portfoliosQuery(api: ApiClient) {
  return queryOptions({
    queryKey: [...PORTFOLIO_KEY, 'list'] as const,
    queryFn: ({ signal }) => api.call(API_ROUTES.portfolio.list, {}, { signal }),
  });
}

export function transactionsQuery(api: ApiClient, portfolioId: EntityId) {
  return queryOptions({
    queryKey: [...PORTFOLIO_KEY, 'transactions', portfolioId] as const,
    queryFn: ({ signal }) =>
      api.call(API_ROUTES.portfolio.transactions, { params: { id: portfolioId } }, { signal }),
  });
}

function selectionKey(selection: PortfolioSelection): string {
  return `${selection.portfolioId ?? 'all'}|${selection.currency ?? 'own'}`;
}

export function holdingsQuery(api: ApiClient, selection: PortfolioSelection) {
  return queryOptions({
    queryKey: [...PORTFOLIO_KEY, 'holdings', selectionKey(selection)] as const,
    queryFn: ({ signal }) =>
      api.call(API_ROUTES.portfolio.holdings, { query: selection }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function statisticsQuery(api: ApiClient, selection: PortfolioSelection) {
  return queryOptions({
    queryKey: [...PORTFOLIO_KEY, 'statistics', selectionKey(selection)] as const,
    queryFn: ({ signal }) =>
      api.call(API_ROUTES.portfolio.statistics, { query: selection }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function historyQuery(
  api: ApiClient,
  selection: PortfolioSelection,
  range: PortfolioHistoryRange,
  timeZone: string,
) {
  return queryOptions({
    queryKey: [...PORTFOLIO_KEY, 'history', selectionKey(selection), range, timeZone] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.portfolio.history,
        { query: { ...selection, range, timeZone } },
        { signal },
      ),
    // A history still being built is asked again until it is done.
    refetchInterval: (query) => (query.state.data?.rebuilding === true ? 2_000 : false),
  });
}

/** The names transaction types have on screen and in files (DegenView's `type_name`). */
export const TYPE_LABELS: Readonly<Record<PortfolioTransactionType, string>> = {
  buy: 'Buy',
  sell: 'Sell',
  transfer_in: 'Transfer In',
  transfer_out: 'Transfer Out',
  reward: 'Reward',
  staking_reward: 'Staking Reward',
  airdrop: 'Airdrop',
  mining: 'Mining',
  interest: 'Interest',
  fee: 'Fee',
  adjustment: 'Adjustment',
};

/** The currencies' codes, for menus. */
export const CURRENCY_LABELS: Readonly<Record<PortfolioCurrency, string>> = {
  usd: 'USD',
  eur: 'EUR',
  gbp: 'GBP',
  jpy: 'JPY',
  chf: 'CHF',
  btc: 'BTC',
};

/** What to tell the person about a call that failed. */
export function failureMessage(error: unknown, m: Messages = en): string {
  if (isApiFailure(error, 'revision_conflict')) return m.portfolio.revisionConflict;
  return describeError(error, m);
}

/** The browser's download of `file`. */
export function browserDownload(file: TextFile): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** The zone the browser shows times in. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
