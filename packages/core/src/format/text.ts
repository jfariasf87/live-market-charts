// Text made fit to show to someone else: without the characters that move or hide the text beside
// them (`HIDDEN_CONTROL` of `@md/protocol/base`), which a room refuses.
import { HIDDEN_CONTROL, HIDDEN_CONTROL_IN_LINES } from '@md/protocol/base';

const EVERY_HIDDEN_CONTROL = new RegExp(HIDDEN_CONTROL.source, 'gu');
const EVERY_HIDDEN_CONTROL_IN_LINES = new RegExp(HIDDEN_CONTROL_IN_LINES.source, 'gu');

/**
 * `text` without its controls, line and paragraph separators and text-direction controls; with
 * `lines`, its tabs and line feeds stay. Everything else is kept as it was.
 */
export function withoutHiddenControls(text: string, lines = false): string {
  return text.replace(lines ? EVERY_HIDDEN_CONTROL_IN_LINES : EVERY_HIDDEN_CONTROL, '');
}
