// The app's own state, beside what the server holds (which the query cache keeps): the theme
// shown and the language setting, each following its setting once it is read.
import { create } from 'zustand';
import { type LanguageSetting, rememberedLanguage, rememberLanguage } from '../i18n/core.ts';
import { applyTheme, rememberedTheme, type ThemeChoice } from './theme.ts';

/** The browser's storage, when the page may use it. */
function localStore(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface AppState {
  readonly theme: ThemeChoice;
  readonly language: LanguageSetting;
  /** Shows `theme`, and remembers it for the next start. */
  setTheme(theme: ThemeChoice): void;
  /** Switches to `language`, and remembers it for the next start. */
  setLanguage(language: LanguageSetting): void;
}

/** The app's store. */
export const useAppStore = create<AppState>()((set) => ({
  theme: rememberedTheme(localStore()),
  language: rememberedLanguage(localStore()),
  setTheme(theme) {
    if (typeof document !== 'undefined') applyTheme(theme, document.documentElement, localStore());
    set({ theme });
  },
  setLanguage(language) {
    rememberLanguage(language, localStore());
    set({ language });
  },
}));
