// Ported from DegenView src/ui/workspace/tool_sidebar.rs (`show`, `cursor_tile`, `menu_tile`,
// `tool_menu`, `menu_row`, `star_button`, `tile_button`) and src/ui/workspace/cursor_menu.rs
// (GPL-3.0-only).
// The tool rail beside the chart: the cursor tile and its menu, a tile for each menu of tools (it
// shows the last tool used from its menu and arms it; its corner, a right-click or → opens the
// menu), the ruler and Zoom In; under a rule the magnet, Keep drawing, and lock, hide and remove
// all. A lit tile is grey, never blue. On a touch screen a tile opens its menu, every target is
// 44 px, and nothing needs hover.
import { CURSOR_MODES, type CursorMode, ZOOM_IN } from '@md/chart/api';
import { nextMagnetMode } from '@md/core/drawing/magnet';
import { isReadableDrawing, RULER_TOOL_ID, type V1DrawingToolId } from '@md/protocol/drawing';
import {
  Check,
  Crosshair,
  Dot,
  Eraser,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Magnet,
  MousePointer2,
  PencilLine,
  Presentation,
  Star,
  Trash2,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useMediaQuery } from '../../app/media.ts';
import { en, type Messages, useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import { removeAllMessage } from './actions.ts';
import { type DrawingUi, useDrawingUi } from './context.tsx';
import { ToolGlyph } from './glyphs.tsx';
import { cursorFavorite, type Favorite, useDrawingToolsUi } from './prefs.ts';
import { shortcutLabel, toolShortcut } from './shortcuts.ts';
import {
  menuOf,
  menuSections,
  RAIL_MENUS,
  type RailMenu,
  type RailTool,
  railToolLabel,
} from './tools.ts';

/** The cursors' glyphs (`cursor_menu::icon`). */
export function CursorGlyph({
  mode,
  size = 18,
}: {
  readonly mode: CursorMode;
  readonly size?: number;
}) {
  switch (mode) {
    case 'cross':
      return <Crosshair size={size} aria-hidden />;
    case 'dot':
      return <Dot size={size} strokeWidth={4} aria-hidden />;
    case 'arrow':
      return <MousePointer2 size={size} aria-hidden />;
    case 'demonstration':
      return <Presentation size={size} aria-hidden />;
    case 'eraser':
      return <Eraser size={size} aria-hidden />;
  }
}

/** The label of the values tooltip's switch in the cursor menu (`TOGGLE_LABEL`). */
export const VALUES_TOOLTIP_LABEL = en.settings.charts.valuesTooltipTitle;

/** Whether the page is used with a finger: menus open on a tap, targets are 44 px. */
export function useCoarse(): boolean {
  return useMediaQuery('(pointer: coarse)');
}

/** How a tile is lit (`Active`): off, armed, or a switched-on option. */
type Lit = 'off' | 'armed' | 'on';

interface TileProps extends Omit<ComponentProps<'button'>, 'children'> {
  readonly label: string;
  readonly lit?: Lit;
  readonly icon: ReactNode;
  /** A small corner mark: the tile opens a menu. */
  readonly notch?: boolean;
  /** A one-letter caption in the corner (the magnet's strength). */
  readonly mark?: string | null;
}

/** The tile every rail control shares (`tile_button`): a bare glyph, a grey plate when lit. */
export function Tile({
  label,
  lit = 'off',
  icon,
  notch = false,
  mark = null,
  className,
  ...rest
}: TileProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={lit !== 'off'}
      title={label}
      {...rest}
      className={cx(
        'relative flex size-[34px] shrink-0 items-center justify-center rounded-[10px] text-text-secondary select-none coarse:size-11',
        'hover:bg-hover hover:text-text active:scale-[0.94] disabled:opacity-35 disabled:hover:bg-transparent',
        lit !== 'off' &&
          'bg-selected text-text ring-1 ring-selected-stroke ring-inset hover:bg-selected-hover',
        className,
      )}
    >
      {icon}
      {notch ? (
        <svg
          width={5}
          height={5}
          viewBox="0 0 5 5"
          aria-hidden
          className="absolute end-1 bottom-1 fill-current opacity-70"
        >
          <path d="M5 0V5H0z" />
        </svg>
      ) : null}
      {mark === null ? null : (
        <span aria-hidden className="absolute end-1 bottom-0.5 text-[9px] leading-none">
          {mark}
        </span>
      )}
    </button>
  );
}

/** The star at a row's right end: a target of its own, so a click never picks the row. */
export function StarButton({
  name,
  favorite,
  onToggle,
}: {
  readonly name: string;
  readonly favorite: boolean;
  readonly onToggle: () => void;
}) {
  const m = useMessages();
  const hint = favorite ? m.drawing.rail.removeFavorite : m.drawing.rail.addFavorite;
  return (
    <button
      type="button"
      aria-pressed={favorite}
      aria-label={m.drawing.rail.favoriteAria(name)}
      title={hint}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={cx(
        'absolute top-1/2 end-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md coarse:size-11',
        favorite ? 'text-text' : 'text-text-tertiary hover:text-text',
      )}
    >
      <Star size={14} aria-hidden fill={favorite ? 'currentColor' : 'none'} />
    </button>
  );
}

const ROW =
  'flex h-[30px] cursor-default select-none items-center gap-2.5 whitespace-nowrap rounded-md pe-10 ps-2 text-text outline-none coarse:h-11 coarse:pe-14 data-[highlighted]:bg-selected data-[disabled]:opacity-50';

/** One row of a tool menu: glyph, name, its shortcut, a check on the armed tool, the star. */
function ToolRow({
  tool,
  ui,
  favorites,
  onFavorite,
}: {
  readonly tool: V1DrawingToolId;
  readonly ui: DrawingUi;
  readonly favorites: readonly Favorite[];
  readonly onFavorite: (favorite: Favorite) => void;
}) {
  const m = useMessages();
  const label = railToolLabel(tool, m);
  const shortcut = toolShortcut(tool);
  return (
    <div className="relative">
      <DropdownMenu.Item
        className={ROW}
        disabled={!ui.canDraw}
        onSelect={() => ui.arm(tool)}
        aria-label={label}
      >
        <span className="text-text-secondary">
          <ToolGlyph tool={tool} size={17} />
        </span>
        <span className="flex-1">{label}</span>
        {shortcut === null ? null : (
          <span className="ps-4 text-caption text-text-tertiary">{shortcutLabel(shortcut)}</span>
        )}
        <span className="flex w-3 justify-center">
          {ui.armed === tool ? <Check size={12} aria-hidden /> : null}
        </span>
      </DropdownMenu.Item>
      <StarButton
        name={label}
        favorite={favorites.includes(tool)}
        onToggle={() => onFavorite(tool)}
      />
    </div>
  );
}

/** The rows of `menu`: a heading for each group and a row for each tool (`tool_menu`). */
function ToolMenuRows({ menu, ui }: { readonly menu: RailMenu; readonly ui: DrawingUi }) {
  const m = useMessages();
  const favorites = useDrawingToolsUi((state) => state.favorites);
  const toggleFavorite = useDrawingToolsUi((state) => state.toggleFavorite);
  return (
    <>
      {menuSections(menu, m).map((section, index) => (
        <DropdownMenu.Group key={section.group} className={index > 0 ? 'mt-1.5' : undefined}>
          <DropdownMenu.Label className="px-2 pt-1 pb-0.5 text-caption font-semibold text-text-tertiary uppercase">
            {section.title}
          </DropdownMenu.Label>
          {section.tools.map((tool) => (
            <ToolRow
              key={tool}
              tool={tool}
              ui={ui}
              favorites={favorites}
              onFavorite={toggleFavorite}
            />
          ))}
        </DropdownMenu.Group>
      ))}
    </>
  );
}

/** A menu's floating panel beside the rail: as wide as its rows, scrolling on a short window. */
function RailMenuPanel({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={8}
        aria-label={label}
        className={cx(
          MENU_PANEL,
          'max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto',
        )}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

/**
 * A menu tile's corner on a mouse: a button of its own that opens the tile's menu, drawn as one.
 * Its mark is larger than a tile's notch, and the corner lights apart from the tile under the
 * pointer, so the two targets read as two. Sized in pixels: a theme's larger root font must not
 * grow it over the tile's middle, which arms the tool.
 */
function MenuCorner({
  label,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'absolute end-0 bottom-0 flex size-[14px] items-end justify-end rounded-[4px] rounded-ee-[10px] p-[3px]',
        'text-text-secondary opacity-80 hover:bg-hover hover:text-text hover:opacity-100',
        'disabled:opacity-35 disabled:hover:bg-transparent',
      )}
    >
      <svg width={7} height={7} viewBox="0 0 7 7" aria-hidden className="fill-current">
        <path d="M7 0V7H0z" />
      </svg>
    </button>
  );
}

/**
 * A tile that opens a menu of tools (`menu_tile`): it shows the last tool used from its menu and
 * arms it on a click; its corner, a right-click or → opens the menu. A finger opens the menu.
 */
function MenuTile({
  menu,
  shown,
  ui,
}: {
  readonly menu: RailMenu;
  readonly shown: V1DrawingToolId;
  readonly ui: DrawingUi;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const coarse = useCoarse();
  const label = railToolLabel(shown, m);
  const cornerLabel = m.drawing.menuCorners[menu];
  const armedHere = menuOf(ui.armed) === menu;
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
      <div className="relative">
        <DropdownMenu.Trigger asChild>
          <Tile
            label={coarse ? cornerLabel : label}
            lit={armedHere ? 'armed' : 'off'}
            icon={<ToolGlyph tool={shown} />}
            // On a mouse the corner is a button of its own, which draws the mark.
            notch={coarse}
            disabled={!ui.canDraw}
            // The trigger opens on a press: on a mouse the tile arms its tool instead.
            onPointerDown={(event) => {
              if (!coarse) event.preventDefault();
            }}
            onClick={() => {
              if (coarse) setOpen(true);
              else ui.toggle(shown);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                setOpen(true);
              } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                if (coarse) setOpen(true);
                else ui.toggle(shown);
              }
            }}
          />
        </DropdownMenu.Trigger>
        {coarse ? null : (
          <MenuCorner label={cornerLabel} disabled={!ui.canDraw} onClick={() => setOpen(!open)} />
        )}
      </div>
      <RailMenuPanel label={cornerLabel}>
        <ToolMenuRows menu={menu} ui={ui} />
      </RailMenuPanel>
    </DropdownMenu.Root>
  );
}

/** The cursor menu's rows: the five cursors, each with its star, and the values tooltip switch. */
export function CursorMenuRows({ ui }: { readonly ui: DrawingUi }) {
  const m = useMessages();
  const favorites = useDrawingToolsUi((state) => state.favorites);
  const toggleFavorite = useDrawingToolsUi((state) => state.toggleFavorite);
  return (
    <>
      {CURSOR_MODES.map((mode) => {
        const cursorLabel = m.settings.charts.cursors[mode];
        return (
          <div key={mode} className="relative">
            <DropdownMenu.Item
              className={ROW}
              onSelect={() => ui.chooseCursor(mode)}
              aria-label={cursorLabel}
            >
              <span className="text-text-secondary">
                <CursorGlyph mode={mode} size={17} />
              </span>
              <span className="flex-1">{cursorLabel}</span>
              <span className="flex w-3 justify-center">
                {ui.cursor === mode ? <Check size={12} aria-hidden /> : null}
              </span>
            </DropdownMenu.Item>
            <StarButton
              name={cursorLabel}
              favorite={favorites.includes(cursorFavorite(mode))}
              onToggle={() => toggleFavorite(cursorFavorite(mode))}
            />
          </div>
        );
      })}
      <DropdownMenu.Separator className="my-1 h-px bg-separator" />
      <DropdownMenu.CheckboxItem
        checked={ui.prefs.valuesTooltip}
        // A switch keeps the menu open.
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => ui.setPrefs({ valuesTooltip: checked === true })}
        className={cx(ROW, 'justify-between pe-2 coarse:pe-2')}
      >
        <span>{m.settings.charts.valuesTooltipTitle}</span>
        <span
          aria-hidden
          className={cx(
            'relative h-5 w-8 shrink-0 rounded-full transition-colors',
            ui.prefs.valuesTooltip ? 'bg-text' : 'bg-well',
          )}
        >
          <span
            className={cx(
              'absolute top-0.5 size-4 rounded-full bg-surface transition-[inset-inline-start]',
              ui.prefs.valuesTooltip ? 'start-3.5' : 'start-0.5',
            )}
          />
        </span>
      </DropdownMenu.CheckboxItem>
    </>
  );
}

/** The cursor tile: the cursor in force, and a click opens the cursor menu (`cursor_tile`). */
function CursorTile({ ui }: { readonly ui: DrawingUi }) {
  const m = useMessages();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Tile label={m.drawing.rail.cursors} icon={<CursorGlyph mode={ui.cursor} />} notch />
      </DropdownMenu.Trigger>
      <RailMenuPanel label={m.drawing.rail.cursors}>
        <CursorMenuRows ui={ui} />
      </RailMenuPanel>
    </DropdownMenu.Root>
  );
}

/** A tile that arms one tool: the ruler, Zoom In. */
function ToolTile({ tool, ui }: { readonly tool: RailTool; readonly ui: DrawingUi }) {
  const m = useMessages();
  return (
    <Tile
      label={railToolLabel(tool, m)}
      lit={ui.armed === tool ? 'armed' : 'off'}
      icon={<ToolGlyph tool={tool} />}
      disabled={tool === ZOOM_IN && ui.chart === null}
      onClick={() => ui.toggle(tool)}
    />
  );
}

/** What the options say, for the rail and the sheet alike. */
export function optionLabels(ui: DrawingUi, messages: Messages = en) {
  return {
    magnet: messages.drawing.magnet[ui.prefs.magnet],
    keep: ui.prefs.keepDrawing
      ? messages.drawing.rail.keepDrawingOn
      : messages.drawing.rail.keepDrawingOff,
    lock: ui.lock.allLocked ? messages.drawing.rail.unlockAll : messages.drawing.rail.lockAll,
    hide: ui.state.hideAll ? messages.drawing.rail.showAll : messages.drawing.rail.hideAll,
    remove: messages.drawing.rail.removeAll,
  };
}

/** How many drawings Remove all would take. */
export function removableCount(ui: DrawingUi): number {
  return ui.state.drawings.filter(isReadableDrawing).length;
}

/** "Remove all drawings?", asked before they go. */
export function RemoveAllPrompt({ ui }: { readonly ui: DrawingUi }) {
  const m = useMessages();
  return (
    <ConfirmDialog
      open={ui.removeAllAsked}
      onOpenChange={ui.askRemoveAll}
      title={m.drawing.rail.removeAllTitle}
      message={removeAllMessage(removableCount(ui), m)}
      action={m.drawing.rail.removeAllAction}
      destructive
      onAction={ui.removeAll}
    />
  );
}

/** The options under the tools: the magnet, Keep drawing, and lock, hide and remove all. */
function OptionTiles({ ui }: { readonly ui: DrawingUi }) {
  const m = useMessages();
  const labels = optionLabels(ui, m);
  const magnet = ui.prefs.magnet;
  const mark = m.drawing.magnetMark[magnet];
  const drawings = ui.lock.any;
  return (
    <>
      <Tile
        label={labels.magnet}
        lit={magnet === 'off' ? 'off' : 'on'}
        icon={<Magnet size={18} aria-hidden />}
        mark={mark}
        onClick={() => ui.setPrefs({ magnet: nextMagnetMode(magnet) })}
      />
      <Tile
        label={labels.keep}
        lit={ui.prefs.keepDrawing ? 'on' : 'off'}
        icon={<PencilLine size={18} aria-hidden />}
        onClick={() => ui.setPrefs({ keepDrawing: !ui.prefs.keepDrawing })}
      />
      <Tile
        label={labels.lock}
        lit={ui.lock.allLocked ? 'on' : 'off'}
        icon={
          ui.lock.allLocked ? <Lock size={18} aria-hidden /> : <LockOpen size={18} aria-hidden />
        }
        disabled={!drawings}
        onClick={ui.toggleLockAll}
      />
      <Tile
        label={labels.hide}
        lit={ui.state.hideAll ? 'on' : 'off'}
        icon={ui.state.hideAll ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        disabled={!drawings && !ui.state.hideAll}
        onClick={ui.toggleHideAll}
      />
      <Tile
        label={labels.remove}
        icon={<Trash2 size={18} aria-hidden />}
        disabled={!drawings}
        onClick={() => ui.askRemoveAll(true)}
      />
    </>
  );
}

/** The rail beside the chart (`tool_sidebar::show`). */
export function ToolRail() {
  const m = useMessages();
  const ui = useDrawingUi();
  const menuTools = useDrawingToolsUi((state) => state.menuTools);
  return (
    <nav
      aria-label={m.drawing.rail.ariaLabel}
      className="flex w-11 shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-e border-separator bg-chrome py-2.5 coarse:w-14"
    >
      <CursorTile ui={ui} />
      {RAIL_MENUS.map((menu) => (
        <MenuTile key={menu} menu={menu} shown={menuTools[menu]} ui={ui} />
      ))}
      <ToolTile tool={RULER_TOOL_ID} ui={ui} />
      <ToolTile tool={ZOOM_IN} ui={ui} />
      <span aria-hidden className="my-0.5 h-px w-[22px] shrink-0 bg-separator" />
      <OptionTiles ui={ui} />
      <RemoveAllPrompt ui={ui} />
    </nav>
  );
}
