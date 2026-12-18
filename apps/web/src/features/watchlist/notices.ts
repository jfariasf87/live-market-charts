// Why a watchlist change was refused, in plain words: the server's codes read as DegenView's
// `WatchlistError::notice` says them, a short title and the sentence under it. Decided on the
// failure's kind and code, never on its text.
import type { WatchlistNotice } from '@md/core/watchlist';
import type { ErrorCode } from '@md/protocol/errors';
import { isApiFailure } from '../../api/client.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';

/** How a write went: done, or refused with the server's code and what to tell the person. */
export type WriteOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** The server's code; `null` when the server was not reached or answered no problem. */
      readonly code: ErrorCode | null;
      readonly notice: WatchlistNotice;
    };

/**
 * The notice for a failed watchlist call. `subject` names the market or list it was about, for
 * "“BTCUSDT” is already in this watchlist."
 */
export function failureNotice(error: unknown, subject?: string, m: Messages = en): WatchlistNotice {
  const n = m.watchlist.notices;
  const label = subject ?? n.thisMarket;
  if (!isApiFailure(error)) {
    return { title: n.couldNotSave, message: describeError(error, m) };
  }
  switch (error.code) {
    case 'watchlist_duplicate_market':
      return { title: n.duplicateTitle, message: n.duplicateMessage(label) };
    case 'watchlist_full':
      return { title: n.listFullTitle, message: n.listFullMessage };
    case 'too_many_watchlists':
      return { title: n.tooManyListsTitle, message: n.tooManyListsMessage };
    case 'not_found':
      return { title: n.notFoundTitle, message: n.notFoundMessage };
    case 'storage_unavailable':
      return {
        title: n.persistenceUnavailableTitle,
        message: n.persistenceUnavailableMessage,
      };
    case 'favorites_not_deletable':
      return {
        title: n.favoritesNotDeletableTitle,
        message: n.favoritesNotDeletableMessage,
      };
    case 'revision_conflict':
      return {
        title: n.revisionConflictTitle,
        message: n.revisionConflictMessage,
      };
    default:
      return { title: n.couldNotSave, message: describeError(error, m) };
  }
}

/** A refused write. */
export function refused(error: unknown, subject?: string, m: Messages = en): WriteOutcome {
  return {
    ok: false,
    code: isApiFailure(error) ? error.code : null,
    notice: failureNotice(error, subject, m),
  };
}
