// Which built files the service worker keeps (W-12).

/**
 * The languages with a catalog chunk of their own (`assets/es-<hash>.js`): every language but
 * English, which is part of the app. Listed here and not read from `i18n/core.ts`, which would
 * bring the settings schema into the worker; `precache.test.ts` holds the list to `LANGUAGES`.
 */
const CATALOG_LANGUAGES: readonly string[] = [
  'ar',
  'de',
  'es',
  'fa',
  'fr',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt',
  'ru',
  'th',
  'tr',
  'uk',
  'vi',
  'zh',
];

/**
 * Whether `url` is one language's catalog. The app asks for it when that language is chosen, so
 * the worker leaves it out. Every other chunk is kept, whatever its name: `cx-<hash>.js` is two
 * letters as well and part of every page. A chunk of the page that is left out is asked of the
 * server, and once the server holds a newer build it is not there: the older page cannot start,
 * stays blank, and so never moves to the new build either.
 */
export function isCatalogChunk(url: string): boolean {
  const language = /^assets\/([a-z]{2})-[\w-]+\.js$/.exec(url)?.[1];
  return language !== undefined && CATALOG_LANGUAGES.includes(language);
}
