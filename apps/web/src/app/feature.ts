// What a feature of the app is, as the shell sees it. Each feature is a folder under
// `src/features/` (the chart, watchlists, the Pine editor, alerts, paper trading, the portfolio,
// settings) with a `feature.tsx` that exports `feature`: its pages, its place in the navigation,
// and what it mounts once in the frame. The shell finds them with `import.meta.glob`, so adding a
// feature touches no shell file.
import type { ComponentType } from 'react';
import type { RouteObject } from 'react-router';
import type { Messages } from '../i18n/en.ts';

/** An icon the navigation draws: a `lucide-react` icon, or one shaped like it. */
export type NavIcon = ComponentType<{
  readonly size?: number | string;
  readonly strokeWidth?: number | string;
  readonly 'aria-hidden'?: boolean | 'true' | 'false';
}>;

/** A feature's entry in the navigation: the sidebar, the tablet's rail and the phone's tabs. */
export interface FeatureNav {
  /** Where it leads: one of the feature's routes, from the root (`/chart`). */
  readonly to: `/${string}`;
  /** One or two words, or a selector into the active message catalog. */
  readonly label: string | ((messages: Messages) => string);
  readonly icon: NavIcon;
  /** Lower comes first. */
  readonly order: number;
  /** A tab of its own on a phone; the rest are under More. */
  readonly phoneTab?: boolean;
  /**
   * Set apart from the entries before it: after a hairline, its name in the text's colour where
   * the others' are secondary (the online site's Donate).
   */
  readonly apart?: boolean;
}

/** Resolves a navigation entry's label in `messages`. */
export function navLabel(entry: FeatureNav, messages: Messages): string {
  return typeof entry.label === 'function' ? entry.label(messages) : entry.label;
}

/** One feature. */
export interface Feature {
  /** Its folder's name under `src/features/`. */
  readonly id: string;
  /**
   * Its pages, inside the signed-in frame: React Router route objects, their paths from the root
   * without the leading slash (`chart`, `alerts/:id`). Load pages lazily (`lazy`), so a page's code
   * arrives when it is first opened.
   */
  readonly routes?: readonly RouteObject[];
  readonly nav?: FeatureNav;
  /** Mounted once in the frame while signed in: a listener with no page (alert banners). */
  readonly mount?: ComponentType;
}

/** Declares a feature; `feature.tsx` exports the result as `feature`. */
export function defineFeature(feature: Feature): Feature {
  return feature;
}
