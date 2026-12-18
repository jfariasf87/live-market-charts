// Ported from DegenView src/model/watchlist/mod.rs (GPL-3.0-only).
import {
  MAX_WATCHLIST_ENTRIES,
  MAX_WATCHLIST_NAME_CHARS,
  MAX_WATCHLISTS,
} from '@md/protocol/watchlist';

/** Every refusal a watchlist operation can return; decide on `kind`, never on message text. */
export type WatchlistError =
  | { readonly kind: 'duplicate'; readonly name: string }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'empty_name' }
  | { readonly kind: 'name_too_long' }
  | { readonly kind: 'invalid_name' }
  | { readonly kind: 'ambiguous_section'; readonly title: string }
  | { readonly kind: 'list_full' }
  | { readonly kind: 'too_many_lists' }
  | { readonly kind: 'persistence_unavailable' }
  | { readonly kind: 'save_failed' };

/** Outcome of a pure watchlist operation. */
export type WatchlistResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WatchlistError };

/** A refusal as the UI shows it: a short title and the sentence under it (`WatchlistNotice`). */
export interface WatchlistNotice {
  readonly title: string;
  readonly message: string;
}

export function ok<T>(value: T): WatchlistResult<T> {
  return { ok: true, value };
}

export function err<T = never>(error: WatchlistError): WatchlistResult<T> {
  return { ok: false, error };
}

/** Plain error text matching DegenView's `Display` for `WatchlistError`. */
export function watchlistErrorMessage(error: WatchlistError): string {
  switch (error.kind) {
    case 'duplicate':
      return `"${error.name}" is already in this watchlist`;
    case 'not_found':
      return 'That watchlist item no longer exists';
    case 'empty_name':
      return "A name can't be empty";
    case 'name_too_long':
      return `A name can be at most ${MAX_WATCHLIST_NAME_CHARS} characters`;
    case 'invalid_name':
      return "A name can't contain control characters";
    case 'ambiguous_section':
      return `More than one section is called "${error.title}": use its section_id`;
    case 'list_full':
      return `A watchlist holds at most ${MAX_WATCHLIST_ENTRIES} items`;
    case 'too_many_lists':
      return `You can have at most ${MAX_WATCHLISTS} watchlists`;
    case 'persistence_unavailable':
      return "Your saved watchlists couldn't be read, so changes are turned off to protect them";
    case 'save_failed':
      return "Your watchlists couldn't be saved";
  }
}

/** Titled user-facing notice matching DegenView's `WatchlistError::notice`. */
export function watchlistErrorNotice(error: WatchlistError): WatchlistNotice {
  let title: string;
  switch (error.kind) {
    case 'duplicate':
      title = 'Already in Watchlist';
      break;
    case 'not_found':
      title = 'Item Not Found';
      break;
    case 'empty_name':
    case 'name_too_long':
    case 'invalid_name':
      title = 'Invalid Name';
      break;
    case 'ambiguous_section':
      title = 'Ambiguous Section';
      break;
    case 'list_full':
      title = 'Watchlist Full';
      break;
    case 'too_many_lists':
      title = 'Too Many Watchlists';
      break;
    case 'persistence_unavailable':
      title = 'Changes Turned Off';
      break;
    case 'save_failed':
      title = 'Couldn\u2019t Save';
      break;
  }

  const message =
    error.kind === 'duplicate'
      ? `\u201c${error.name}\u201d is already in this watchlist.`
      : `${watchlistErrorMessage(error)}.`;

  return { title, message };
}
