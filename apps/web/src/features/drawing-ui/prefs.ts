// Ported from DegenView src/model/drawings/favorites.rs (`Favorite`, `BarPrefs`) and
// src/workspace/drawing/favorites.rs (`toggle_favorite`) (GPL-3.0-only).
// What the drawing tools remember on this device besides the settings: the starred tools and
// cursors in the order they were starred, the tool each rail tile shows, and where the favorites
// bar was left (a share of the room it moves in, 0 top-left to 1 bottom-right). Kept in the
// browser's storage, so a reload opens the same. A starred name this build does not know is kept
// and left out of the bar.
import { CURSOR_MODES, type CursorMode } from '@md/chart/api';
import type { V1DrawingToolId } from '@md/protocol/drawing';
import { create } from 'zustand';
import {
  DEFAULT_MENU_TOOLS,
  isDrawnTool,
  type MenuTools,
  RAIL_MENUS,
  type RailTool,
  rememberTool,
} from './tools.ts';

/** Where the browser keeps it. */
export const DRAWING_TOOLS_STORAGE_KEY = 'md.drawingTools';

/** A starred tool by its id, or a cursor as `cursor:` and its name. */
export type Favorite = string;

/** The favorite a cursor is. */
export function cursorFavorite(mode: CursorMode): Favorite {
  return `cursor:${mode}`;
}

/** What a favorite arms, when this build knows it. */
export type FavoriteItem =
  | { readonly kind: 'tool'; readonly tool: V1DrawingToolId }
  | { readonly kind: 'cursor'; readonly mode: CursorMode };

/** What `favorite` is; `null` for a name this build does not know. */
export function favoriteItem(favorite: Favorite): FavoriteItem | null {
  if (favorite.startsWith('cursor:')) {
    const mode = CURSOR_MODES.find((each) => `cursor:${each}` === favorite);
    return mode === undefined ? null : { kind: 'cursor', mode };
  }
  return isDrawnTool(favorite) ? { kind: 'tool', tool: favorite } : null;
}

/** Where the favorites bar was left, as shares of the room it has. */
export interface BarPlace {
  readonly x: number;
  readonly y: number;
}

interface Remembered {
  readonly favorites: readonly Favorite[];
  readonly menuTools: MenuTools;
  /** `null` until the bar is first moved: it starts centred near the top. */
  readonly bar: BarPlace | null;
}

const NOTHING_REMEMBERED: Remembered = { favorites: [], menuTools: DEFAULT_MENU_TOOLS, bar: null };

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function share(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(Math.max(value, 0), 1)
    : null;
}

function read(): Remembered {
  try {
    const text = storage()?.getItem(DRAWING_TOOLS_STORAGE_KEY);
    if (text === null || text === undefined) return NOTHING_REMEMBERED;
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return NOTHING_REMEMBERED;
    const fields = value as Readonly<Record<string, unknown>>;
    const favorites = Array.isArray(fields.favorites)
      ? [...new Set(fields.favorites.filter((each): each is string => typeof each === 'string'))]
      : [];
    const stored =
      typeof fields.menuTools === 'object' && fields.menuTools !== null
        ? (fields.menuTools as Readonly<Record<string, unknown>>)
        : {};
    let menuTools = DEFAULT_MENU_TOOLS;
    for (const menu of RAIL_MENUS) {
      const tool = stored[menu];
      if (typeof tool === 'string' && isDrawnTool(tool)) menuTools = rememberTool(menuTools, tool);
    }
    const place =
      typeof fields.bar === 'object' && fields.bar !== null
        ? (fields.bar as Readonly<Record<string, unknown>>)
        : null;
    const x = share(place?.x);
    const y = share(place?.y);
    return { favorites, menuTools, bar: x === null || y === null ? null : { x, y } };
  } catch {
    return NOTHING_REMEMBERED;
  }
}

function write(state: Remembered): void {
  try {
    storage()?.setItem(DRAWING_TOOLS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // A private window or full storage: it is remembered for this visit only.
  }
}

interface DrawingToolsUi extends Remembered {
  /** Stars `favorite` at the end of the list, or takes its star away (`toggle_favorite`). */
  toggleFavorite(favorite: Favorite): void;
  /** The tile of `tool`'s menu shows it from now on (`remember_group_tool`). */
  rememberTool(tool: RailTool): void;
  setBar(place: BarPlace): void;
  /** Reads the storage again (a test, another tab). */
  reload(): void;
}

export const useDrawingToolsUi = create<DrawingToolsUi>()((set, get) => {
  const save = (change: Partial<Remembered>) => {
    set(change);
    const { favorites, menuTools, bar } = get();
    write({ favorites, menuTools, bar });
  };
  return {
    ...read(),
    toggleFavorite(favorite) {
      const favorites = get().favorites;
      save({
        favorites: favorites.includes(favorite)
          ? favorites.filter((each) => each !== favorite)
          : [...favorites, favorite],
      });
    },
    rememberTool(tool) {
      const menuTools = rememberTool(get().menuTools, tool);
      if (menuTools !== get().menuTools) save({ menuTools });
    },
    setBar(place) {
      save({ bar: place });
    },
    reload() {
      set(read());
    },
  };
});
