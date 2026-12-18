import { DEFAULT_LANGUAGE, type LanguageCode } from './core.ts';
import { en, type Messages } from './en.ts';

type CatalogImports = Partial<Record<LanguageCode, () => Promise<Messages>>>;

export interface CatalogLoader {
  readonly get: (code: LanguageCode) => Messages | undefined;
  readonly load: (code: LanguageCode) => Promise<Messages>;
  readonly supports: (code: LanguageCode) => boolean;
}

/** Shares in-flight imports and keeps successful loads for later visits. */
export function createCatalogLoader(english: Messages, imports: CatalogImports): CatalogLoader {
  const loaded = new Map<LanguageCode, Messages>([[DEFAULT_LANGUAGE, english]]);
  const pending = new Map<LanguageCode, Promise<Messages>>();
  return {
    get: (code) => loaded.get(code),
    supports: (code) => code === DEFAULT_LANGUAGE || imports[code] !== undefined,
    load(code) {
      const cached = loaded.get(code);
      if (cached !== undefined) return Promise.resolve(cached);
      const existing = pending.get(code);
      if (existing !== undefined) return existing;
      const importCatalog = imports[code];
      if (importCatalog === undefined) {
        return Promise.reject(new Error(`Missing catalog for ${code}`));
      }
      const request = Promise.resolve()
        .then(importCatalog)
        .then((messages) => {
          loaded.set(code, messages);
          return messages;
        })
        .finally(() => pending.delete(code));
      pending.set(code, request);
      return request;
    },
  };
}

export const CATALOGS = createCatalogLoader(en, {
  es: () => import('./es.ts').then(({ es }) => es),
  zh: () => import('./zh.ts').then(({ zh }) => zh),
  ja: () => import('./ja.ts').then(({ ja }) => ja),
  ko: () => import('./ko.ts').then(({ ko }) => ko),
  ar: () => import('./ar.ts').then(({ ar }) => ar),
  fa: () => import('./fa.ts').then(({ fa }) => fa),
  hi: () => import('./hi.ts').then(({ hi }) => hi),
  pt: () => import('./pt.ts').then(({ pt }) => pt),
  fr: () => import('./fr.ts').then(({ fr }) => fr),
  it: () => import('./it.ts').then(({ it }) => it),
  ru: () => import('./ru.ts').then(({ ru }) => ru),
  uk: () => import('./uk.ts').then(({ uk }) => uk),
  tr: () => import('./tr.ts').then(({ tr }) => tr),
  de: () => import('./de.ts').then(({ de }) => de),
  pl: () => import('./pl.ts').then(({ pl }) => pl),
  nl: () => import('./nl.ts').then(({ nl }) => nl),
  vi: () => import('./vi.ts').then(({ vi }) => vi),
  th: () => import('./th.ts').then(({ th }) => th),
  id: () => import('./id.ts').then(({ id }) => id),
});

/** Loads the personal app's catalog for `code`. */
export const loadCatalog = CATALOGS.load;

/** Returns a catalog that has already loaded. */
export const catalogFor = CATALOGS.get;
