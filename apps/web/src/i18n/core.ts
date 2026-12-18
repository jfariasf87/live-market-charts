// Language selection, browser-language resolution, local storage persistence, and Intl.PluralRules
// pluralisation. Pure helpers live here so both message catalogs (`en.ts`, `es.ts`) and the React
// provider (`index.ts`) can import them without circular dependencies.
import { SETTINGS_DEFAULTS, type Settings } from '@md/protocol/settings';

/** Supported languages, each named in its own language. */
export const LANGUAGES = [
  { code: 'en', name: 'English', tag: 'en', direction: 'ltr' },
  { code: 'es', name: 'Español', tag: 'es', direction: 'ltr' },
  { code: 'zh', name: '简体中文', tag: 'zh-Hans', direction: 'ltr' },
  { code: 'hi', name: 'हिन्दी', tag: 'hi', direction: 'ltr' },
  { code: 'ar', name: 'العربية', tag: 'ar', direction: 'rtl' },
  { code: 'pt', name: 'Português (Brasil)', tag: 'pt-BR', direction: 'ltr' },
  { code: 'fr', name: 'Français', tag: 'fr', direction: 'ltr' },
  { code: 'ru', name: 'Русский', tag: 'ru', direction: 'ltr' },
  { code: 'id', name: 'Bahasa Indonesia', tag: 'id', direction: 'ltr' },
  { code: 'de', name: 'Deutsch', tag: 'de', direction: 'ltr' },
  { code: 'ja', name: '日本語', tag: 'ja', direction: 'ltr' },
  { code: 'tr', name: 'Türkçe', tag: 'tr', direction: 'ltr' },
  { code: 'ko', name: '한국어', tag: 'ko', direction: 'ltr' },
  { code: 'vi', name: 'Tiếng Việt', tag: 'vi', direction: 'ltr' },
  { code: 'it', name: 'Italiano', tag: 'it', direction: 'ltr' },
  { code: 'pl', name: 'Polski', tag: 'pl', direction: 'ltr' },
  { code: 'uk', name: 'Українська', tag: 'uk', direction: 'ltr' },
  { code: 'th', name: 'ไทย', tag: 'th', direction: 'ltr' },
  { code: 'fa', name: 'فارسی', tag: 'fa', direction: 'rtl' },
  { code: 'nl', name: 'Nederlands', tag: 'nl', direction: 'ltr' },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];
export type LanguageSetting = Required<Settings>['language'];

export const DEFAULT_LANGUAGE: LanguageCode = 'en';

export function languageInfo(code: LanguageCode): (typeof LANGUAGES)[number] {
  return LANGUAGES.find((language) => language.code === code) ?? LANGUAGES[0];
}

/** Where the browser remembers the last language choice for pre-auth and initial paint. */
export const LANGUAGE_STORAGE_KEY = 'md.language';

export type PluralForms = {
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
  readonly other: string;
};

const pluralRulesCache = new Map<LanguageCode, Intl.PluralRules>();

function pluralRulesFor(language: LanguageCode): Intl.PluralRules {
  let rules = pluralRulesCache.get(language);
  if (rules === undefined) {
    rules = new Intl.PluralRules(languageInfo(language).tag);
    pluralRulesCache.set(language, rules);
  }
  return rules;
}

/** Picks the plural form for `count` in `language` using `Intl.PluralRules`. */
export function plural(language: LanguageCode, count: number, forms: PluralForms): string {
  const category = pluralRulesFor(language).select(count);
  return forms[category] ?? forms.other;
}

/** Whether `code` is one of `LANGUAGES`. */
export function isSupportedLanguage(code: string): code is LanguageCode {
  return LANGUAGES.some((language) => language.code === code);
}

/** Whether `value` is a valid `LanguageSetting` (`auto` or a supported language code). */
export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'auto' || (typeof value === 'string' && isSupportedLanguage(value));
}

/**
 * Resolves a language setting against `browserLanguages`:
 * - an explicit supported language wins;
 * - `'auto'` picks the first browser language whose primary subtag is supported (`es-CO` → `'es'`),
 *   falling back to English (`'en'`).
 */
export function resolveLanguage(
  setting: LanguageSetting,
  browserLanguages: readonly string[] = [],
  available: (code: LanguageCode) => boolean = isSupportedLanguage,
): LanguageCode {
  if (setting !== 'auto') return available(setting) ? setting : DEFAULT_LANGUAGE;
  for (const tag of browserLanguages) {
    const [primary = '', ...subtags] = tag.trim().toLowerCase().split(/[-_]/);
    if (primary === 'zh' && subtags.some((part) => ['hant', 'tw', 'hk', 'mo'].includes(part))) {
      continue;
    }
    if (isSupportedLanguage(primary) && available(primary)) return primary;
  }
  return DEFAULT_LANGUAGE;
}

/** Reads `navigator.languages` (or `[navigator.language]`) safely in browser or Node environments. */
export function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return typeof navigator.language === 'string' && navigator.language !== ''
    ? [navigator.language]
    : [];
}

/** The language choice the browser remembered, or the settings default (`'auto'`). */
export function rememberedLanguage(storage: Pick<Storage, 'getItem'> | null): LanguageSetting {
  try {
    const value = storage?.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguageSetting(value) ? value : SETTINGS_DEFAULTS.language;
  } catch {
    return SETTINGS_DEFAULTS.language;
  }
}

/** Remembers `choice` in `storage` for the next launch. */
export function rememberLanguage(
  choice: LanguageSetting,
  storage: Pick<Storage, 'setItem'> | null,
): void {
  try {
    storage?.setItem(LANGUAGE_STORAGE_KEY, choice);
  } catch {
    // Private browsing or disabled storage falls back to the default on next load.
  }
}
