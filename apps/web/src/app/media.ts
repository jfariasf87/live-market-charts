// What the page knows about the screen it is on: the frame's layout from the viewport's width,
// whether the operating system prefers dark, and the theme a chart should paint in.
import { useSyncExternalStore } from 'react';
import { BREAKPOINTS, type Layout } from './nav.ts';
import { useAppStore } from './store.ts';
import { type ResolvedTheme, resolveTheme } from './theme.ts';

type MatchMedia = (query: string) => MediaQueryList;

/** Each `matchMedia`'s lists, one per query: a list's `matches` follows the screen as it changes. */
const listsOf = new WeakMap<MatchMedia, Map<string, MediaQueryList>>();

/**
 * The page's list for `query`, made once: every render of every component that asks reads it,
 * where a new list each time costs the browser the query parsed and matched again.
 */
export function mediaList(query: string): MediaQueryList | undefined {
  const match: MatchMedia | undefined = globalThis.matchMedia;
  if (match === undefined) return undefined;
  let lists = listsOf.get(match);
  if (lists === undefined) {
    lists = new Map();
    listsOf.set(match, lists);
  }
  let list = lists.get(query);
  if (list === undefined) {
    list = match.call(globalThis, query);
    lists.set(query, list);
  }
  return list;
}

/** Whether `query` matches now, following it as it changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = mediaList(query);
      list?.addEventListener('change', changed);
      return () => list?.removeEventListener('change', changed);
    },
    () => mediaList(query)?.matches ?? false,
    () => false,
  );
}

/** The frame's layout for the viewport now. */
export function useLayout(): Layout {
  const desktop = useMediaQuery(`(min-width: ${BREAKPOINTS.desktop}px)`);
  const tablet = useMediaQuery(`(min-width: ${BREAKPOINTS.tablet}px)`);
  if (desktop) return 'desktop';
  return tablet ? 'tablet' : 'phone';
}

/** The theme the page shows now: a chart paints with `chartPalette(useResolvedTheme())`. */
export function useResolvedTheme(): ResolvedTheme {
  const choice = useAppStore((state) => state.theme);
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)');
  return resolveTheme(choice, prefersDark);
}
