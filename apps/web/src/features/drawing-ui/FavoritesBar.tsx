// Ported from DegenView src/ui/workspace/favorites_bar.rs (`show`, `bar_size`) and
// src/workspace/drawing/favorites.rs (`press_favorite`) (GPL-3.0-only).
// The starred tools and cursors, in a small bar floating over the chart: a grip to move it, then a
// button for each. A button is the rail's choice (it lights the armed tool, and a press on the lit
// one puts it down). The bar starts centred near the top, and is left where it was dragged, as a
// share of the room it moves in, so a resized window keeps it inside. Nothing starred, no bar.
import type { CursorMode } from '@md/chart/api';
import { GripVertical } from 'lucide-react';
import { useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { type DrawingUi, useDrawingUi } from './context.tsx';
import { ToolGlyph } from './glyphs.tsx';
import { type BarPlace, type FavoriteItem, favoriteItem, useDrawingToolsUi } from './prefs.ts';
import { CursorGlyph } from './ToolRail.tsx';
import { railToolLabel } from './tools.ts';

/** Where the bar starts: centred, near the top of the chart (`BarPrefs::default`). */
export const DEFAULT_BAR_PLACE: BarPlace = { x: 0.5, y: 0.02 };

/** What a press on a favorite does (`press_favorite`). */
export function pressFavorite(ui: DrawingUi, item: FavoriteItem): void {
  if (item.kind === 'tool') {
    ui.toggle(item.tool);
    return;
  }
  // The lit cursor puts itself down, back to the cross; any other takes the pointer.
  const lit = ui.armed === null && ui.cursor === item.mode;
  ui.chooseCursor(lit ? 'cross' : item.mode);
}

function share(value: number, room: number): number {
  return room <= 0 ? 0 : Math.min(Math.max(value / room, 0), 1);
}

/** The bar, while something is starred. */
export function FavoritesBar() {
  const m = useMessages();
  const ui = useDrawingUi();
  const favorites = useDrawingToolsUi((state) => state.favorites);
  const stored = useDrawingToolsUi((state) => state.bar);
  const setBar = useDrawingToolsUi((state) => state.setBar);
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState<BarPlace | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const items = favorites.flatMap((favorite) => {
    const item = favoriteItem(favorite);
    return item === null ? [] : [{ favorite, item }];
  });
  if (items.length === 0) return null;
  const place = moving ?? stored ?? DEFAULT_BAR_PLACE;
  const room = () => {
    const bar = ref.current;
    const area = bar?.parentElement;
    return {
      width: Math.max((area?.clientWidth ?? 0) - (bar?.offsetWidth ?? 0), 0),
      height: Math.max((area?.clientHeight ?? 0) - (bar?.offsetHeight ?? 0), 0),
    };
  };
  const { width, height } = room();
  const lit = (item: FavoriteItem) =>
    item.kind === 'tool' ? ui.armed === item.tool : ui.armed === null && ui.cursor === item.mode;
  const label = (item: FavoriteItem) =>
    item.kind === 'tool'
      ? railToolLabel(item.tool, m)
      : m.settings.charts.cursors[item.mode as CursorMode];
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={m.drawing.favoritesBar.ariaLabel}
      className="absolute z-10 flex items-center gap-0.5 rounded-lg border border-separator bg-surface p-0.5 shadow-float"
      style={{ left: place.x * width, top: place.y * height }}
    >
      <span
        role="presentation"
        title={m.drawing.favoritesBar.moveTitle}
        className="flex h-[30px] w-4 cursor-grab touch-none items-center justify-center text-text-tertiary coarse:h-11 coarse:w-6"
        onPointerDown={(event) => {
          const bar = ref.current;
          if (bar === null) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          drag.current = {
            dx: event.clientX - bar.offsetLeft,
            dy: event.clientY - bar.offsetTop,
          };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (held === null) return;
          const space = room();
          setMoving({
            x: share(event.clientX - held.dx, space.width),
            y: share(event.clientY - held.dy, space.height),
          });
        }}
        onPointerUp={() => {
          drag.current = null;
          // It is saved when it is let go, not while it moves.
          if (moving !== null) setBar(moving);
          setMoving(null);
        }}
      >
        <GripVertical size={14} aria-hidden />
      </span>
      {items.map(({ favorite, item }) => (
        <button
          key={favorite}
          type="button"
          aria-label={label(item)}
          aria-pressed={lit(item)}
          title={label(item)}
          disabled={item.kind === 'tool' && !ui.canDraw}
          onClick={() => pressFavorite(ui, item)}
          className={cx(
            'flex size-[30px] items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text disabled:opacity-35 coarse:size-11',
            lit(item) && 'bg-selected text-text',
          )}
        >
          {item.kind === 'tool' ? <ToolGlyph tool={item.tool} /> : <CursorGlyph mode={item.mode} />}
        </button>
      ))}
    </div>
  );
}
