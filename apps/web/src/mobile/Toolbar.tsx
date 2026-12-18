// A toolbar of one row that does not scroll: the tools that fit stay in the bar, in their order,
// and the rest go to a More menu at its end, the least needed first. What fits is measured (the
// bar's width, each tool's width when it was last in the bar) whenever the bar or a tool changes
// size, so a tablet keeps what its width allows; a phone puts in the menu from the start the tools
// it never has room for. A tool in the menu is the same control, mounted all along, drawn as a row
// with its name: its own menus and dialogs open from there, and a plain action puts the menu away.
// The menu is as wide as its rows, and goes away with a tap outside it or Escape.
import { Ellipsis } from 'lucide-react';
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLayout } from '../app/media.ts';
import { ToolbarButton, ToolbarSeparator } from '../features/chart/controls.tsx';
import { useMessages } from '../i18n/index.ts';
import { cx } from '../ui/cx.ts';
import { type BarSpacing, overflowing } from './fit.ts';
import { type ToolPlacement, ToolPlacementContext } from './placement.ts';

/** One tool of the bar. */
export interface Tool {
  readonly id: string;
  readonly node: ReactNode;
  /** Lower stays in the bar longer; `pinned` never goes to the menu. */
  readonly rank: number | 'pinned';
  /** Tools of one group sit together, and a hairline sets groups apart. */
  readonly group: string;
  /** On a phone, in the menu however much room there is. */
  readonly phoneMenu?: boolean;
  /** At the bar's end. */
  readonly end?: boolean;
  /** Gives up width (a name that truncates) once nothing else can go to the menu. */
  readonly shrinks?: boolean;
}

/** `gap-1`, a hairline's `mx-1` and its pixel, and the More button before it is measured. */
const SPACING: BarSpacing = { gap: 4, separator: 9, more: 44 };

const NONE: ReadonlySet<string> = new Set();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

export interface FittedToolbarProps {
  /** What the toolbar is for, read by assistive technology. */
  readonly label: string;
  readonly tools: readonly Tool[];
}

/** The toolbar. */
export function FittedToolbar({ label, tools }: FittedToolbarProps) {
  const m = useMessages();
  const layout = useLayout();
  const bar = useRef<HTMLDivElement>(null);
  const widths = useRef(new Map<string, number>());
  const [fitted, setFitted] = useState<ReadonlySet<string>>(NONE);
  const [open, setOpen] = useState(false);
  const panel = useId();
  // A press inside the menu, or on a menu or dialog opened from it, is no press outside it.
  const pressedInside = useRef(false);

  const forced = useMemo(
    () =>
      new Set(
        layout === 'phone' ? tools.filter((tool) => tool.phoneMenu).map((tool) => tool.id) : [],
      ),
    [layout, tools],
  );
  const latest = useRef({ tools, forced });
  latest.current = { tools, forced };

  const measure = useCallback(() => {
    const element = bar.current;
    if (element === null) return;
    const style = getComputedStyle(element);
    const room =
      element.clientWidth -
      (Number.parseFloat(style.paddingLeft) || 0) -
      (Number.parseFloat(style.paddingRight) || 0);
    // No layout yet: nothing is known to overflow.
    if (!(room > 0)) return;
    for (const node of element.querySelectorAll<HTMLElement>('[data-tool]')) {
      const id = node.dataset.tool;
      if (id === undefined) continue;
      // A tool that shrinks is measured at its full width: it gives up room only once nothing
      // else can go to the menu.
      const shrinks = node.style.flexShrink;
      node.style.flexShrink = '0';
      widths.current.set(id, node.getBoundingClientRect().width);
      node.style.flexShrink = shrinks;
    }
    const { tools: all, forced: gone } = latest.current;
    const more =
      element.querySelector<HTMLElement>('[data-more]')?.getBoundingClientRect().width ||
      SPACING.more;
    const candidates = all
      .filter((tool) => !gone.has(tool.id))
      .map((tool) => ({
        id: tool.id,
        width: widths.current.get(tool.id) ?? SPACING.more,
        rank: tool.rank,
        group: tool.end === true ? 'end' : tool.group,
      }));
    // With tools in the menu already, its button takes its room whatever else fits.
    const next =
      gone.size > 0
        ? overflowing(candidates, room - more - SPACING.gap, { ...SPACING, more: 0 })
        : overflowing(candidates, room, { ...SPACING, more });
    setFitted((held) => (sameSet(held, next) ? held : next));
  }, []);

  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const element = bar.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  const inMenu = (tool: Tool) => forced.has(tool.id) || fitted.has(tool.id);
  const menu = tools.filter(inMenu);
  const hasMenu = menu.length > 0;

  useEffect(() => {
    if (!open) return;
    const onDown = () => {
      if (!pressedInside.current) setOpen(false);
      pressedInside.current = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  useEffect(() => {
    if (!hasMenu) setOpen(false);
  }, [hasMenu]);

  const inside: ToolPlacement = useMemo(
    () => ({ placement: 'menu', close: () => setOpen(false) }),
    [],
  );
  const start = tools.filter((tool) => tool.end !== true && !inMenu(tool));
  const end = tools.filter((tool) => tool.end === true && !inMenu(tool));
  const cell = (tool: Tool) => (
    <div
      key={tool.id}
      data-tool={tool.id}
      className={cx(
        'flex items-center empty:hidden',
        tool.shrinks === true ? 'min-w-0 shrink' : 'shrink-0',
      )}
    >
      {tool.node}
    </div>
  );

  return (
    <div className="relative shrink-0">
      <div
        ref={bar}
        role="toolbar"
        aria-label={label}
        className="flex h-11 items-center gap-1 overflow-x-auto border-b border-separator bg-chrome px-2 coarse:h-14"
      >
        {start.map((tool, index) => (
          <Fragment key={tool.id}>
            {index > 0 && start[index - 1]?.group !== tool.group ? <ToolbarSeparator /> : null}
            {cell(tool)}
          </Fragment>
        ))}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {end.map(cell)}
          {hasMenu ? (
            <span data-more="" className="flex shrink-0">
              <ToolbarButton
                aria-label={m.common.moreTools}
                title={m.common.moreTools}
                aria-expanded={open}
                aria-controls={panel}
                onPointerDownCapture={() => {
                  pressedInside.current = true;
                }}
                onClick={() => setOpen((held) => !held)}
                className={cx(open && 'bg-selected')}
              >
                <Ellipsis size={16} aria-hidden />
              </ToolbarButton>
            </span>
          ) : null}
        </div>
      </div>
      <ToolPlacementContext.Provider value={inside}>
        <div
          id={panel}
          onPointerDownCapture={() => {
            pressedInside.current = true;
          }}
          className={cx(
            'absolute top-full end-2 z-40 mt-1 w-max max-w-[calc(100vw-16px)] flex-col gap-0.5 rounded-lg bg-surface p-1 shadow-float',
            open ? 'flex' : 'hidden',
          )}
        >
          {menu.map((tool) => (
            <div key={tool.id} className="flex items-stretch gap-0.5 empty:hidden">
              {tool.node}
            </div>
          ))}
        </div>
      </ToolPlacementContext.Provider>
    </div>
  );
}
