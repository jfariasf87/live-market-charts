// Ported from DegenView src/workspace/drawing/{tool_rail,tools,favorites}.rs (`toggle_tool`,
// `toggle_zoom_in`, `choose_cursor`, `escape`, `press_favorite`, `set_all_locked`) and
// src/workspace/input.rs (the drawing shortcuts) (GPL-3.0-only).
// The drawing tools of one chart page: the drawing layer the chart is made with, the market's
// drawings (`DrawingSession`), the undo history, the tool armed, the cursor and the preferences
// (the settings' magnet, Keep drawing and values tooltip), and what is open over the chart (the
// text editor, the properties dialog, the menu). The rail, the sheet, the toolbar and the keys all
// act through it, so they can never disagree.
import type {
  ChartKeyEvent,
  Ctx2DTextMetrics,
  CursorMode,
  DrawingPrefs,
  TextEditRequest,
} from '@md/chart/api';
import { cursorPersists, fixedAdvanceMetrics, restingCursor, ZOOM_IN } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import type { ToolContext } from '@md/drawings/api';
import { createDrawingLayer, type DrawingLayer } from '@md/drawings/framework';
import { V1_TOOLS } from '@md/drawings/registry';
import type { MarketRef } from '@md/protocol/base';
import type { DrawingCommandBatch, DrawingId } from '@md/protocol/drawing';
import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS, type Settings } from '@md/protocol/settings';
import { useQuery } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApi, useServices } from '../../app/services.tsx';
import { SETTINGS_KEY, settingsQuery } from '../../app/settings.ts';
import { useMessages } from '../../i18n/index.ts';
import {
  copiedStyle,
  deleteCommands,
  duplicateCommands,
  hideCommands,
  lockAllCommands,
  lockCommands,
  lockState,
  pasteStyleCommands,
  removeAllCommands,
  reorderCommands,
  type StackMove,
  type StyleClipboard,
} from './actions.ts';
import { type DrawingStep, UndoHistory, type UndoTimeline } from './history.ts';
import { toolContextOf } from './place.ts';
import { useDrawingToolsUi } from './prefs.ts';
import { DrawingSession, type SessionState, type Timer } from './session.ts';
import { drawingShortcut, typing } from './shortcuts.ts';
import { isDrawnTool, type RailTool, toggledTool } from './tools.ts';

/** The keys the chart answers, handed to it when it does not have the keyboard itself. */
const CHART_KEYS: ReadonlySet<string> = new Set(['Escape', 'Enter', 'Backspace', 'Delete']);

/** A right-click or a long touch on a drawing: where, and on which. */
export interface MenuRequest {
  readonly id: DrawingId;
  readonly x: number;
  readonly y: number;
}

/** The actions on drawings the toolbar, the menu and the keys share (`menu::Action`). */
export type DrawingAction =
  | 'duplicate'
  | 'toggle_lock'
  | 'hide'
  | 'delete'
  | 'copy_style'
  | 'paste_style'
  | StackMove;

const LOADING_STATE: SessionState = {
  phase: 'loading',
  loadError: null,
  drawings: [],
  save: 'saved',
  saveError: null,
  hideAll: false,
  canUndo: false,
  canRedo: false,
};

/** Everything the drawing UI of one chart page reads and does. */
export interface DrawingUi {
  readonly layer: DrawingLayer;
  readonly history: UndoHistory<DrawingStep>;
  readonly session: DrawingSession | null;
  readonly state: SessionState;
  readonly chart: ChartEngine | null;
  readonly host: HTMLElement | null;
  /** The chart is made: the tools drive it until the function returned is called. */
  attach(chart: ChartEngine, host: HTMLElement): () => void;
  /** One frame as the tools read it; `null` before the chart is made. */
  context(): ToolContext | null;
  readonly armed: RailTool | null;
  /** Arms `tool` (from a menu, even when it already is), or puts it down with `null`. */
  arm(tool: RailTool | null): void;
  /** Arms `tool`, or puts it down when it already is (a tile's click). */
  toggle(tool: RailTool): void;
  /** Whether a drawing tool can be armed: the market's drawings are read. */
  readonly canDraw: boolean;
  /** The cursor chosen; an armed tool holds the cross over it meanwhile. */
  readonly cursor: CursorMode;
  chooseCursor(mode: CursorMode): void;
  readonly prefs: DrawingPrefs;
  setPrefs(change: Partial<DrawingPrefs>): void;
  readonly selection: readonly DrawingId[];
  select(ids: readonly DrawingId[]): void;
  /** Applies one user action to the drawings: one undo step. */
  apply(batch: DrawingCommandBatch | null): boolean;
  run(action: DrawingAction, ids?: readonly DrawingId[]): void;
  undo(): void;
  redo(): void;
  /**
   * Takes back (or puts again) the newest drawing step of `market` (its `marketKey`): at once when
   * its drawings are read here, else once they are, after the page shows a chart of it.
   */
  stepIn(market: string, undoing: boolean): void;
  readonly lock: { readonly any: boolean; readonly allLocked: boolean };
  toggleLockAll(): void;
  toggleHideAll(): void;
  readonly removeAllAsked: boolean;
  askRemoveAll(asked: boolean): void;
  removeAll(): void;
  readonly clipboard: StyleClipboard | null;
  readonly textEdit: TextEditRequest | null;
  editText(request: TextEditRequest | null): void;
  readonly properties: DrawingId | null;
  openProperties(id: DrawingId | null): void;
  readonly menu: MenuRequest | null;
  openMenu(menu: MenuRequest | null): void;
  /** A new drawing's id. */
  newId(): DrawingId;
}

const DrawingContext = createContext<DrawingUi | null>(null);

/** The drawing UI of the chart page this is in. */
export function useDrawingUi(): DrawingUi {
  const ui = useContext(DrawingContext);
  if (ui === null) throw new Error('No DrawingProvider is above this.');
  return ui;
}

/** The drawing UI, when the page has one. */
export function useOptionalDrawingUi(): DrawingUi | null {
  return useContext(DrawingContext);
}

function randomId(): DrawingId {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** Text measured as the chart's canvas measures it; a fixed advance where there is no canvas. */
export function canvasMeasure(): (text: string, font: string) => Ctx2DTextMetrics {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = globalThis.document?.createElement('canvas').getContext('2d') ?? null;
  } catch {
    ctx = null;
  }
  if (ctx === null) return fixedAdvanceMetrics;
  const canvas = ctx;
  return (text, font) => {
    canvas.font = font;
    return canvas.measureText(text);
  };
}

const realTimer: Timer = (ms, callback) => {
  const id = globalThis.setTimeout(callback, ms);
  return () => globalThis.clearTimeout(id);
};

/** Whether a menu or a dialog has the keyboard: its keys are its own. */
function inPopup(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"]') !== null
  );
}

/** The provider of one chart's drawing UI. */
export function DrawingProvider({
  market,
  timeline,
  timer = realTimer,
  now = () => performance.now(),
  children,
}: {
  readonly market: MarketRef;
  /** The page's order of undo steps, shared with its layout's; without it, the drawings' own. */
  readonly timeline?: UndoTimeline;
  /** The save's wait: a test's timers, else the page's. */
  readonly timer?: Timer;
  /** The clock a burst of restyles is measured by. */
  readonly now?: () => number;
  readonly children: ReactNode;
}) {
  const api = useApi();
  const { queryClient } = useServices();
  const m = useMessages();
  const messagesRef = useRef(m);
  messagesRef.current = m;
  const measure = useMemo(canvasMeasure, []);
  const [layer] = useState(() =>
    createDrawingLayer({
      tools: V1_TOOLS,
      newId: randomId,
      measure,
      text: messagesRef.current.drawingCanvas,
    }),
  );
  useEffect(() => {
    layer.setText(m.drawingCanvas);
  }, [layer, m.drawingCanvas]);
  const [history] = useState(() => new UndoHistory<DrawingStep>(timeline));
  useEffect(() => history.join(), [history]);
  /** An undo or a redo asked of a market whose drawings are not read here yet. */
  const pendingRef = useRef<{ readonly market: string; readonly undoing: boolean } | null>(null);
  const [chart, setChart] = useState<ChartEngine | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [session, setSession] = useState<DrawingSession | null>(null);
  const [armed, setArmed] = useState<RailTool | null>(null);
  const [moment, setMoment] = useState<CursorMode | null>(null);
  const [chosen, setChosen] = useState<Partial<Settings>>({});
  const [selection, setSelection] = useState<readonly DrawingId[]>([]);
  const [textEdit, setTextEdit] = useState<TextEditRequest | null>(null);
  const [properties, setProperties] = useState<DrawingId | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [clipboard, setClipboard] = useState<StyleClipboard | null>(null);
  const [removeAllAsked, setRemoveAllAsked] = useState(false);
  const rememberTool = useDrawingToolsUi((ui) => ui.rememberTool);
  const timerRef = useRef(timer);
  const nowRef = useRef(now);
  timerRef.current = timer;
  nowRef.current = now;

  const settings = useQuery(settingsQuery(api));
  const stored = settings.data?.settings ?? {};
  const pick = <Key extends keyof Settings>(key: Key): Required<Settings>[Key] =>
    (chosen[key] ?? stored[key] ?? SETTINGS_DEFAULTS[key]) as Required<Settings>[Key];
  const magnet = pick('magnet');
  const keepDrawing = pick('keepDrawing');
  const valuesTooltip = pick('valuesTooltip');
  const prefs = useMemo<DrawingPrefs>(
    () => ({ magnet, keepDrawing, valuesTooltip }),
    [magnet, keepDrawing, valuesTooltip],
  );
  const cursor = moment ?? restingCursor(pick('cursor'));

  const patchSettings = useCallback(
    (patch: Partial<Settings>) => {
      setChosen((held) => ({ ...held, ...patch }));
      api
        .call(API_ROUTES.settings.update, { body: patch })
        .then((document) => queryClient.setQueryData(SETTINGS_KEY, document))
        // A preference that did not save holds for this visit: the chart keeps it.
        .catch(() => {});
    },
    [api, queryClient],
  );

  // One session per market: its set is read, shown and saved. The steps of the other markets stay:
  // the page's Undo shows their chart and takes them back there (`stepIn`).
  const { source, symbol } = market;
  useEffect(() => {
    const made = new DrawingSession({
      market: { source, symbol },
      load: (signal) =>
        api.call(API_ROUTES.drawing.getDrawings, { query: { source, symbol } }, { signal }),
      save: (body, options) =>
        api.call(API_ROUTES.drawing.replaceDrawings, { body }, { keepalive: options.leaving }),
      history,
      now: () => nowRef.current(),
      timer: (ms, callback) => timerRef.current(ms, callback),
      messages: () => messagesRef.current,
    });
    if (pendingRef.current?.market !== made.key) pendingRef.current = null;
    setSession(made);
    setTextEdit(null);
    setProperties(null);
    setMenu(null);
    void made.start().then(() => {
      const pending = pendingRef.current;
      if (pending?.market !== made.key || made.getState().phase !== 'ready') return;
      pendingRef.current = null;
      if (pending.undoing) made.undo();
      else made.redo();
    });
    // What waits is saved when the page is left or put away, with keepalive: a page being left
    // cancels an ordinary request.
    const flush = () => void made.flush({ leaving: true });
    const hidden = () => {
      if (globalThis.document?.visibilityState === 'hidden') flush();
    };
    globalThis.addEventListener?.('pagehide', flush);
    globalThis.document?.addEventListener('visibilitychange', hidden);
    return () => {
      globalThis.removeEventListener?.('pagehide', flush);
      globalThis.document?.removeEventListener('visibilitychange', hidden);
      made.dispose();
    };
  }, [api, history, source, symbol]);

  const state = useSyncExternalStore(
    session?.subscribe ?? noSubscribe,
    session?.getState ?? loadingState,
    session?.getState ?? loadingState,
  );

  useEffect(() => {
    if (chart === null || session === null) return;
    return session.bind(chart);
  }, [chart, session]);

  // While a drawing change is not saved (waiting, being saved, or failed), leaving the page asks
  // first: a reload within the save's wait, or a set too big for a keepalive request, would lose
  // it.
  const unsaved = state.save !== 'saved';
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Browsers before the standard's preventDefault asked only when returnValue was set.
      event.returnValue = true;
    };
    globalThis.addEventListener?.('beforeunload', ask);
    return () => globalThis.removeEventListener?.('beforeunload', ask);
  }, [unsaved]);

  // The chart follows the choices made here.
  useEffect(() => {
    chart?.setDrawingPrefs(prefs);
  }, [chart, prefs]);
  useEffect(() => {
    // An armed tool or Zoom In holds the cross; the cursor chosen waits under it.
    chart?.setCursor(armed === null ? cursor : 'cross');
  }, [chart, armed, cursor]);
  useEffect(() => {
    chart?.armTool(armed);
  }, [chart, armed]);

  // What the chart says.
  useEffect(() => {
    if (chart === null) return;
    const readSelection = () => setSelection(chart.frame().drawings.selected);
    const stops = [
      chart.on('drawingsSelected', ({ ids }) => setSelection(ids)),
      chart.on('toolFinished', () => setArmed(null)),
      chart.on('textEditRequested', (request) => {
        setMenu(null);
        setTextEdit(request);
      }),
      chart.on('drawingPropertiesRequested', ({ id }) => setProperties(id)),
      chart.on('contextMenu', (event) => {
        if (event.target.kind !== 'drawing') return;
        const id = event.target.id;
        if (!chart.frame().drawings.selected.includes(id)) chart.selectDrawings([id]);
        setMenu({ id, x: event.x, y: event.y });
      }),
    ];
    readSelection();
    return () => {
      for (const stop of stops) stop();
    };
  }, [chart]);

  // A set handed over drops the ids it no longer holds from the selection, without a word.
  useEffect(() => {
    if (chart !== null) setSelection(chart.frame().drawings.selected);
  }, [chart, state.drawings, state.hideAll]);

  const canDraw = state.phase === 'ready';
  const arm = useCallback(
    (tool: RailTool | null) => {
      // A drawing tool waits for the market's drawings; the ruler and Zoom In keep nothing.
      if (tool !== null && isDrawnTool(tool) && !canDraw) return;
      if (tool !== null) rememberTool(tool);
      setArmed(tool);
    },
    [canDraw, rememberTool],
  );

  const selectIds = useCallback(
    (ids: readonly DrawingId[]) => {
      chart?.selectDrawings(ids);
    },
    [chart],
  );

  const apply = useCallback(
    (batch: DrawingCommandBatch | null) =>
      batch === null ? false : (session?.apply(batch) ?? false),
    [session],
  );

  const context = useCallback(
    () => (chart === null ? null : toolContextOf(chart.frame(), measure)),
    [chart, measure],
  );

  const run = useCallback(
    (action: DrawingAction, ids: readonly DrawingId[] = selection) => {
      if (session === null) return;
      const list = session.drawings;
      switch (action) {
        case 'duplicate': {
          const ctx = context();
          if (ctx === null) return;
          const { batch, created } = duplicateCommands(list, ids, randomId, ctx);
          if (apply(batch)) selectIds(created);
          return;
        }
        case 'toggle_lock':
          apply(lockCommands(list, ids));
          return;
        case 'hide':
          if (apply(hideCommands(list, ids))) selectIds([]);
          return;
        case 'delete':
          if (apply(deleteCommands(list, ids))) selectIds([]);
          return;
        case 'copy_style': {
          const copied = copiedStyle(list, ids);
          if (copied !== null) setClipboard(copied);
          return;
        }
        case 'paste_style':
          if (clipboard !== null) apply(pasteStyleCommands(list, ids, clipboard));
          return;
        default:
          apply(reorderCommands(list, ids, action));
      }
    },
    [apply, clipboard, context, selectIds, selection, session],
  );

  const lock = lockState(state.drawings);
  const undo = useCallback(() => {
    setTextEdit(null);
    session?.undo();
  }, [session]);
  const redo = useCallback(() => {
    setTextEdit(null);
    session?.redo();
  }, [session]);
  const stepIn = useCallback(
    (key: string, undoing: boolean) => {
      setTextEdit(null);
      if (session?.key === key && session.getState().phase === 'ready') {
        pendingRef.current = null;
        if (undoing) session.undo();
        else session.redo();
        return;
      }
      pendingRef.current = { market: key, undoing };
    },
    [session],
  );

  const toggleHideAll = useCallback(() => {
    if (session === null) return;
    const hide = !session.getState().hideAll;
    if (hide) selectIds([]);
    session.setHideAll(hide);
  }, [selectIds, session]);

  const chooseCursor = useCallback(
    (mode: CursorMode) => {
      // A cursor takes the pointer from the armed tool and from Zoom In (`choose_cursor`).
      setArmed(null);
      if (cursorPersists(mode)) {
        setMoment(null);
        patchSettings({ cursor: mode });
      } else {
        // The Eraser and Demonstration are of the moment: nothing stays picked under them.
        setMoment(mode);
        selectIds([]);
      }
    },
    [patchSettings, selectIds],
  );

  const ui: DrawingUi = {
    layer,
    history,
    session,
    state,
    chart,
    host,
    attach: (made, element) => {
      setChart(made);
      setHost(element);
      return () => {
        setChart((held) => (held === made ? null : held));
        setHost((held) => (held === element ? null : held));
      };
    },
    context,
    armed,
    arm,
    toggle: (tool) => arm(toggledTool(armed, tool)),
    canDraw,
    cursor,
    chooseCursor,
    prefs,
    setPrefs: (change) => patchSettings(change),
    selection,
    select: selectIds,
    apply,
    run,
    undo,
    redo,
    stepIn,
    lock,
    toggleLockAll: () => {
      if (session !== null) apply(lockAllCommands(session.drawings, !lock.allLocked));
    },
    toggleHideAll,
    removeAllAsked,
    askRemoveAll: setRemoveAllAsked,
    removeAll: () => {
      setRemoveAllAsked(false);
      if (session !== null && apply(removeAllCommands(session.drawings))) selectIds([]);
    },
    clipboard,
    textEdit,
    editText: setTextEdit,
    properties,
    openProperties: setProperties,
    menu,
    openMenu: setMenu,
    newId: randomId,
  };

  // The keys: the chart's own when it does not have the keyboard, then Escape's steps back, then
  // the shortcuts. Keys typed into a field, a menu or a dialog are theirs.
  const latest = useRef(ui);
  latest.current = ui;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || typing(event.target) || inPopup(event.target)) return;
      const now = latest.current;
      const engine = now.chart;
      const outside = event.target !== now.host;
      const onPage = event.target === null || event.target === globalThis.document?.body;
      if (
        engine !== null &&
        outside &&
        CHART_KEYS.has(event.key) &&
        (event.key === 'Escape' || onPage) &&
        engine.key(event as ChartKeyEvent)
      ) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        if (escapeStep(now, setMoment)) event.preventDefault();
        return;
      }
      if (event.repeat) return;
      const shortcut = drawingShortcut(event);
      if (shortcut === null) return;
      event.preventDefault();
      switch (shortcut.kind) {
        case 'undo':
          now.undo();
          return;
        case 'redo':
          now.redo();
          return;
        case 'duplicate':
          now.run('duplicate');
          return;
        case 'hide_all':
          now.toggleHideAll();
          return;
        case 'tool':
          now.toggle(shortcut.tool);
          return;
      }
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, []);

  return <DrawingContext.Provider value={ui}>{children}</DrawingContext.Provider>;
}

/**
 * Escape's step back, one level a press (`tools.escape`): the armed tool or Zoom In, then a cursor
 * of the moment back to the resting one, then the selection. Returns whether it did anything.
 */
function escapeStep(ui: DrawingUi, setMoment: (mode: CursorMode | null) => void): boolean {
  if (ui.armed !== null) {
    ui.arm(null);
    return true;
  }
  if (!cursorPersists(ui.cursor)) {
    setMoment(null);
    return true;
  }
  if (ui.selection.length > 0) {
    ui.select([]);
    return true;
  }
  return false;
}

const noSubscribe = () => () => {};
const loadingState = () => LOADING_STATE;

/** Whether `tool` is Zoom In. */
export function isZoomIn(tool: RailTool | null): boolean {
  return tool === ZOOM_IN;
}
