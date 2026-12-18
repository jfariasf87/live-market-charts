// Ported from DegenView src/service/watchlist_quotes/engine.rs (`fetch`, `fetch_chunked`,
// `fetch_page`, `bisect`, `poll`) (GPL-3.0-only).
// Asking a provider for a batch of prices: provider-sized pages, a page the provider refuses
// halved until the refused symbols are found (within a budget), and a rate limit that stops the
// round's remaining requests at once. Then a round: plan, fetch every due source together, apply.

import type { SourceId } from '@md/protocol/base';
import type { FetchOptions } from '@md/providers/provider';
import {
  otherError,
  type ProviderError,
  type QuoteSource,
  type SourceQuote,
} from '@md/providers/provider';
import type { FailedSymbols, Planned, QuoteEngine, QuotesOutcome } from './engine.ts';

/**
 * The most requests one source may spend in a round looking for the symbols a provider refuses:
 * enough for several delisted markets in a full batch, far below one request per symbol. What it
 * cannot isolate is reported as failed, not retried (`ISOLATION_BUDGET`).
 */
export const ISOLATION_BUDGET = 64;

interface MutableOutcome {
  readonly quotes: Map<string, SourceQuote>;
  readonly rejected: Set<string>;
  readonly failed: FailedSymbols[];
}

function emptyOutcome(): MutableOutcome {
  return { quotes: new Map(), rejected: new Set(), failed: [] };
}

function failing(symbols: readonly string[], error: ProviderError): MutableOutcome {
  return { quotes: new Map(), rejected: new Set(), failed: [{ symbols: [...symbols], error }] };
}

/** `part` folded into `into`: a price already held stays (`absorb`). */
function absorb(into: MutableOutcome, part: QuotesOutcome): void {
  for (const [symbol, quote] of part.quotes)
    if (!into.quotes.has(symbol)) into.quotes.set(symbol, quote);
  for (const symbol of part.rejected) into.rejected.add(symbol);
  into.failed.push(...part.failed);
}

const rateLimited = (outcome: QuotesOutcome): ProviderError | undefined =>
  outcome.failed.find(({ error }) => error.kind === 'rate_limited')?.error;

/**
 * A batch in provider-sized pages (`fetch_chunked`). When the provider refuses a page outright it is
 * halved until the bad symbols are found, so one delisted market does not blank the list, within
 * `isolationBudget` extra requests; a rate limit stops the round's remaining pages at once.
 */
export async function fetchQuotes(
  source: SourceId,
  quotes: QuoteSource,
  symbols: readonly string[],
  options: FetchOptions,
  isolationBudget: number = ISOLATION_BUDGET,
): Promise<QuotesOutcome> {
  const budget = { left: isolationBudget };
  const merged = emptyOutcome();
  const size = Math.max(quotes.maxSymbols, 1);
  let limited: ProviderError | undefined;
  for (let at = 0; at < symbols.length; at += size) {
    const page = symbols.slice(at, at + size);
    if (limited !== undefined) {
      absorb(merged, failing(page, limited));
      continue;
    }
    const part = await fetchPage(source, quotes, page, options, budget);
    limited = rateLimited(part);
    absorb(merged, part);
  }
  return merged;
}

/** One page: asks the provider; on a refusal, isolates the refused symbols (`fetch_page`). */
async function fetchPage(
  source: SourceId,
  quotes: QuoteSource,
  symbols: readonly string[],
  options: FetchOptions,
  budget: { left: number },
): Promise<QuotesOutcome> {
  const refusal = { message: '' };
  const outcome = await bisect(source, quotes, symbols, options, budget, refusal);
  // Every symbol of a page refused one by one is the page's fault, not theirs: a request the
  // provider will not take (a revoked key, a region, a changed endpoint) must back the source off,
  // not mark a whole list as unknown markets.
  if (
    symbols.length > 1 &&
    outcome.quotes.size === 0 &&
    outcome.failed.length === 0 &&
    outcome.rejected.size === symbols.length
  ) {
    return failing(symbols, otherError(source, refusal.message));
  }
  return outcome;
}

/** A whole page the provider refused by name (Binance's HTTP 400 for one unknown symbol). */
const isRefusal = (error: ProviderError): boolean => error.kind === 'unknown_market';

async function bisect(
  source: SourceId,
  quotes: QuoteSource,
  symbols: readonly string[],
  options: FetchOptions,
  budget: { left: number },
  refusal: { message: string },
): Promise<QuotesOutcome> {
  const result = await quotes.fetch(symbols, options);
  if (result.ok) {
    const { value } = result;
    return {
      quotes: new Map(value.quotes),
      rejected: new Set(value.rejected),
      failed: [...value.failed],
    };
  }
  const { error } = result;
  if (!isRefusal(error)) return failing(symbols, error);
  if (refusal.message === '') refusal.message = error.message;
  if (symbols.length <= 1) return { quotes: new Map(), rejected: new Set(symbols), failed: [] };
  if (budget.left < 2) {
    return failing(symbols, otherError(source, `${error.message} (too many markets to isolate)`));
  }
  budget.left -= 2;
  const middle = Math.floor(symbols.length / 2);
  const merged = emptyOutcome();
  absorb(merged, await bisect(source, quotes, symbols.slice(0, middle), options, budget, refusal));
  const limited = rateLimited(merged);
  // A rate limit in one half means the other half would meet it too.
  absorb(
    merged,
    limited !== undefined
      ? failing(symbols.slice(middle), limited)
      : await bisect(source, quotes, symbols.slice(middle), options, budget, refusal),
  );
  return merged;
}

/**
 * One full round (`poll`): plan, fetch every due source together, apply what each answered at the
 * time it all came back. A source whose provider has no REST quotes is never planned.
 */
export async function pollRound(
  engine: QuoteEngine,
  quotesOf: (source: SourceId) => QuoteSource | undefined,
  now: () => number,
  options: FetchOptions,
): Promise<void> {
  const plan: readonly Planned[] = engine.plan(now());
  if (plan.length === 0) return;
  const outcomes = await Promise.all(
    plan.map(async (planned) => {
      const quotes = quotesOf(planned.source);
      const symbols = planned.requests.map((request) => request.symbol);
      if (quotes === undefined)
        return failing(symbols, otherError(planned.source, 'No quotes from this provider'));
      try {
        return await fetchQuotes(planned.source, quotes, symbols, options);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failing(symbols, otherError(planned.source, `The quote request failed: ${message}`));
      }
    }),
  );
  const receivedAt = now();
  plan.forEach((planned, index) => {
    const outcome = outcomes[index];
    if (outcome !== undefined) engine.apply(planned, outcome, receivedAt);
  });
}
