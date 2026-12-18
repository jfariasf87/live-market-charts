// The active catalog and the language and direction of the document.
import { Direction } from 'radix-ui';
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import {
  CATALOGS,
  type CatalogLoader,
  catalogFor,
  createCatalogLoader,
  loadCatalog,
} from './catalogs.ts';
import {
  browserLanguages,
  DEFAULT_LANGUAGE,
  isLanguageSetting,
  isSupportedLanguage,
  LANGUAGE_STORAGE_KEY,
  LANGUAGES,
  type LanguageCode,
  type LanguageSetting,
  languageInfo,
  type PluralForms,
  plural,
  rememberedLanguage,
  rememberLanguage,
  resolveLanguage,
} from './core.ts';
import { en, type Messages } from './en.ts';
import { describeError, describeErrorCode, describeProviderError } from './errors.ts';

interface I18nValue {
  readonly language: LanguageCode;
  readonly messages: Messages;
}

const ENGLISH: I18nValue = {
  language: DEFAULT_LANGUAGE,
  messages: en,
};

const I18nContext = createContext(ENGLISH);
const CatalogContext = createContext(CATALOGS);

export interface I18nProviderProps {
  /** The saved or automatically resolved language. */
  readonly setting: LanguageSetting;
  /** Optional browser language list override (defaults to `navigator.languages`). */
  readonly browser?: readonly string[];
  /** The catalogs to speak from: an app built on these features may word some things its way. */
  readonly catalogs?: CatalogLoader;
  readonly children: ReactNode;
}

/**
 * Holds the active language until the next catalog is ready. The browser metadata and catalog
 * switch in the same render.
 */
export function I18nProvider({
  setting,
  browser,
  catalogs = CATALOGS,
  children,
}: I18nProviderProps) {
  const language = resolveLanguage(setting, browser ?? browserLanguages(), catalogs.supports);
  const ready = catalogs.get(language);
  const [previous, setPrevious] = useState<I18nValue | null>(null);
  const active = ready === undefined ? previous : { language, messages: ready };
  useEffect(() => {
    if (ready !== undefined) {
      setPrevious({ language, messages: ready });
      return;
    }
    let current = true;
    void catalogs.load(language).then(
      (messages) => {
        if (current) setPrevious({ language, messages });
      },
      () => {
        if (current) setPrevious((value) => value ?? englishFor(catalogs));
      },
    );
    return () => {
      current = false;
    };
  }, [catalogs, language, ready]);

  useLayoutEffect(() => {
    if (active !== null) applyDocumentLanguage(active.language, active.messages);
  }, [active?.language, active?.messages]);

  if (active === null) return null;
  return createElement(
    CatalogContext.Provider,
    { value: catalogs },
    createElement(
      Direction.Provider,
      { dir: languageInfo(active.language).direction },
      createElement(I18nContext.Provider, { value: active }, children),
    ),
  );
}

function englishFor(catalogs: CatalogLoader): I18nValue {
  return { language: DEFAULT_LANGUAGE, messages: catalogs.get(DEFAULT_LANGUAGE) ?? en };
}

export function applyDocumentLanguage(language: LanguageCode, messages: Messages): void {
  const { tag, direction } = languageInfo(language);
  document.documentElement.lang = tag;
  document.documentElement.dir = direction;
  if (document.title === '' || document.title === en.common.appName) {
    document.title = messages.common.appName;
  }
}

export function useCatalogLoader(): CatalogLoader {
  return useContext(CatalogContext);
}

/** The active message catalog from React context (defaults to English outside `I18nProvider`). */
export function useMessages(): Messages {
  return useContext(I18nContext).messages;
}

/** The active resolved language code. */
export function useLanguage(): LanguageCode {
  return useContext(I18nContext).language;
}

export {
  browserLanguages,
  CATALOGS,
  type CatalogLoader,
  catalogFor,
  createCatalogLoader,
  DEFAULT_LANGUAGE,
  describeError,
  describeErrorCode,
  describeProviderError,
  en,
  isLanguageSetting,
  isSupportedLanguage,
  LANGUAGE_STORAGE_KEY,
  LANGUAGES,
  type LanguageCode,
  type LanguageSetting,
  loadCatalog,
  type Messages,
  type PluralForms,
  plural,
  rememberedLanguage,
  rememberLanguage,
  resolveLanguage,
};
