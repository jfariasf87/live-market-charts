// The name a signed-in session is listed with: its `User-Agent` read as "Safari on iPhone". The
// browser is told by the first token that names it (Edge and Opera carry Chrome’s token too, and
// Chrome carries Safari’s), the system the same way.
import { en, type Messages } from '../../i18n/index.ts';

const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bCriOS\/|\bChrome\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMacintosh\b|\bMac OS X\b/, 'Mac'],
  [/\bWindows\b/, 'Windows'],
  [/\bLinux\b/, 'Linux'],
];

function first(text: string, table: readonly (readonly [RegExp, string])[]): string | null {
  return table.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** "Safari on iPhone", "Firefox", "A browser on Windows", or "Unknown browser". */
export function deviceName(userAgent: string | undefined, messages: Messages = en): string {
  const text = userAgent ?? '';
  const browser = first(text, BROWSERS);
  const system = first(text, SYSTEMS);
  if (browser !== null && system !== null) {
    return messages.settings.account.deviceBrowserOnSystem(browser, system);
  }
  if (browser !== null) return browser;
  if (system !== null) return messages.settings.account.deviceGenericOnSystem(system);
  return messages.settings.account.deviceUnknown;
}
