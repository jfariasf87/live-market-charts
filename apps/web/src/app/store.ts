// The app's own state, beside what the server holds (which the query cache keeps): the theme
// shown and the language setting, each following its setting once it is read, and whether this
// browser hides the desktop's menu.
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

/** Holds `hidden` while this browser hides the desktop's menu. */
export const MENU_STORAGE_KEY = 'md.menu';

/** Whether `storage` says the menu is hidden; shown when it says nothing. */
export function rememberedMenuHidden(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(MENU_STORAGE_KEY) === 'hidden';
  } catch {
    return false;
  }
}

export interface AppState {
  readonly theme: ThemeChoice;
  readonly language: LanguageSetting;
  /** Whether a desktop's sidebar is folded to the rail of icons. */
  readonly menuHidden: boolean;
  /** Shows `theme`, and remembers it for the next start. */
  setTheme(theme: ThemeChoice): void;
  /** Switches to `language`, and remembers it for the next start. */
  setLanguage(language: LanguageSetting): void;
  /** Hides or shows the desktop's menu, and remembers it for the next start. */
  setMenuHidden(hidden: boolean): void;
}

/** The app's store. */
export const useAppStore = create<AppState>()((set) => ({
  theme: rememberedTheme(localStore()),
  language: rememberedLanguage(localStore()),
  menuHidden: rememberedMenuHidden(localStore()),
  setTheme(theme) {
    if (typeof document !== 'undefined') applyTheme(theme, document.documentElement, localStore());
    set({ theme });
  },
  setLanguage(language) {
    rememberLanguage(language, localStore());
    set({ language });
  },
  setMenuHidden(menuHidden) {
    try {
      localStore()?.setItem(MENU_STORAGE_KEY, menuHidden ? 'hidden' : 'shown');
    } catch {
      // A browser that keeps nothing (a private window) shows the menu next time.
    }
    set({ menuHidden });
  },
}));
