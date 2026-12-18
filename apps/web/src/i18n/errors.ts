// Translates `ApiFailure` and server error codes through the active message catalog. The server's
// own English text (`problem.title` / `problem.detail`) is never shown directly to the user.
import type { ErrorCode } from '@md/protocol/errors';
import type { ProviderErrorKind } from '@md/protocol/market';
import { isApiFailure } from '../api/client.ts';
import type { Messages } from './en.ts';

/** Looks up a server error code in `messages`, falling back to the generic message if unknown. */
export function describeErrorCode(
  code: ErrorCode | string | null | undefined,
  messages: Messages,
): string {
  if (typeof code === 'string' && Object.hasOwn(messages.errors.codes, code)) {
    return messages.errors.codes[code as ErrorCode];
  }
  return messages.errors.unknown;
}

/** Translates a `ProviderFailure.kind` through `messages`, never showing raw server English text. */
export function describeProviderError(kind: ProviderErrorKind, messages: Messages): string {
  switch (kind) {
    case 'network':
      return messages.errors.codes.provider_unavailable;
    case 'data':
      return messages.errors.codes.provider_data_error;
    case 'missing_key':
      return messages.errors.codes.provider_missing_key;
    case 'unsupported_timeframe':
      return messages.errors.codes.unsupported_timeframe;
    case 'rate_limited':
      return messages.errors.codes.provider_rate_limited;
    case 'region_blocked':
      return messages.errors.codes.provider_region_blocked;
    case 'unknown_market':
      return messages.errors.codes.unknown_market;
    case 'disabled':
    case 'other':
      return messages.errors.unknown;
  }
}

/**
 * Turns any thrown error (usually an `ApiFailure`) into a user-facing message from `messages`,
 * deciding strictly by `kind` and `code`, or by the problem's own kind where the catalog has words
 * for it (`errors.kinds`).
 */
export function describeError(error: unknown, messages: Messages): string {
  if (!isApiFailure(error)) return messages.errors.unknown;
  switch (error.kind) {
    case 'network':
      return messages.errors.network;
    case 'malformed':
      return messages.errors.malformed;
    case 'aborted':
      return messages.errors.aborted;
    case 'problem': {
      const { refusal } = error;
      if (refusal !== null && Object.hasOwn(messages.errors.kinds, refusal)) {
        return messages.errors.kinds[refusal] ?? messages.errors.unknown;
      }
      return describeErrorCode(error.code, messages);
    }
  }
}
