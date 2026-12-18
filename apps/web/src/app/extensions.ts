// What an app built from these features may add to them or take away, through `Services`: the
// personal app passes none, and every feature then behaves as it always has. The online site uses
// them to leave out alerts and to put its own lines and actions where they belong.
import type { ComponentType } from 'react';
import { useOptionalServices } from './services.tsx';

/** The places a feature draws something the app brings, and the parts an app can turn off. */
export interface AppExtensions {
  /** The chart's alert actions: the toolbar's button and the chart's menu. Default `true`. */
  readonly alerts?: boolean;
  /** A line across the frame, over the page. */
  readonly frameNotice?: ComponentType;
  /** More entries of the chart's Share menu, after the image's. */
  readonly shareEntries?: ComponentType;
  /** Mounted with the chart page's layout, inside its providers: work that follows the layout. */
  readonly chartWorkspace?: ComponentType;
  /** A panel beside the chart page's charts, after the watchlist's and the paper panel's. */
  readonly chartBeside?: ComponentType;
  /** A control at the chart toolbar's end. */
  readonly chartToolbar?: ComponentType;
  /**
   * More buttons that show and hide a panel beside the chart, drawn right after the watchlist's and
   * moving with it (the online site's chat).
   */
  readonly chartPanelToggles?: ComponentType;
  /** A panel in the desktop sidebar, under the navigation's entries. */
  readonly sidebarPanel?: ComponentType;
  /** A mark after the app's name at the desktop sidebar's top (the online site's Beta). */
  readonly nameTag?: ComponentType;
  /** A line at the top of the paper trading panel. */
  readonly paperNotice?: ComponentType;
  /** More on the About page, under its header. */
  readonly about?: ComponentType;
  /** The About page's download of the running build's source (`/source.tgz`). Default `true`. */
  readonly sourceDownload?: boolean;
}

const NONE: AppExtensions = {};

/** The app's extensions; none for the personal app. */
export function useExtensions(): AppExtensions {
  return useOptionalServices()?.extensions ?? NONE;
}
