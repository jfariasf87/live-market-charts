// File names and timestamps for shared layout images, formatted in the user's time zone.
import { zoneClock, zonedTimestamp } from '@md/core/format';

/** The application name written in the exported image's footer. */
export const APP_NAME = 'Live Market Charts';

/** Fallback name when a layout name contains only characters stripped for file-system safety. */
const FALLBACK_NAME = 'Layout';

/** Maximum characters kept from the layout name portion of a download file name. */
const MAX_NAME_LENGTH = 48;

/**
 * Strips characters unsafe on Windows, macOS or Linux file systems (`<>:"/\|?*` and control
 * characters), collapses whitespace and removes leading/trailing dots and spaces so the result
 * is always a valid file-name prefix.
 */
export function sanitizeFileNamePart(raw: string): string {
  let cleaned = '';
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || '<>:"/\\|?*'.includes(char)) {
      cleaned += ' ';
    } else {
      cleaned += char;
    }
  }
  const collapsed = cleaned
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, MAX_NAME_LENGTH)
    .replace(/[.\s]+$/g, '');
  return collapsed.length > 0 ? collapsed : FALLBACK_NAME;
}

/**
 * Builds `<layout name> <YYYY-MM-DD HHmm>.png` in the user's time zone, safe for every file
 * system (no colon in the time, and forbidden characters removed from the layout name).
 */
export function shareFileName(layoutName: string, nowMs: number, timeZone: string): string {
  const safeName = sanitizeFileNamePart(layoutName);
  const stamp = zonedTimestamp(nowMs, timeZone).replace(':', '');
  return `${safeName} ${stamp}.png`;
}

/**
 * Formats the capture timestamp shown in the image footer: `YYYY-MM-DD HH:MM <TZ>` in the user's
 * time zone through `zonedTimestamp`.
 */
export function footerTimestamp(nowMs: number, timeZone: string): string {
  const stamp = zonedTimestamp(nowMs, timeZone);
  const short = zoneClock(timeZone).shortName(nowMs);
  return short.length > 0 ? `${stamp} ${short}` : stamp;
}
