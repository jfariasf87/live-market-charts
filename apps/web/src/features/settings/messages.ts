// The words the settings page says a failed call with: mapped by error code / kind through the
// active message catalog, never echoing server English text.
import { describeError, en, type Messages } from '../../i18n/index.ts';

/** What to tell the person about a call that failed. */
export function failureMessage(error: unknown, messages: Messages = en): string {
  return describeError(error, messages);
}
