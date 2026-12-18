// React context owning the chart page's `LayoutSession` and per-layout `ChartLinks` coordinator.
import type { ChartEngine } from '@md/chart/engine';
import { ChartLinks } from '@md/chart/sync';
import type { ChartId } from '@md/protocol/layout';
import { API_ROUTES } from '@md/protocol/rest';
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
import { useLayoutLimits } from '../../app/limits.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import type { Timer } from '../../ws/socket.ts';
import { readLegacyInstances, useIndicatorsStore } from '../indicators/store.ts';
import type { ChartSeed } from './grid.ts';
import {
  type ChartLinkOverrides,
  type LayoutApi,
  LayoutSession,
  type LayoutSessionState,
} from './session.ts';

export interface LayoutContextValue {
  readonly session: LayoutSession;
  readonly state: LayoutSessionState;
  readonly links: ChartLinks;
  /** The mounted chart engines of the active layout, keyed by `ChartId` (for layout image export). */
  readonly charts: ReadonlyMap<ChartId, ChartEngine>;
  /** Registers or unregisters a mounted chart engine in the active layout. */
  readonly registerChart: (id: ChartId, chart: ChartEngine | null) => void;
}

const LayoutContext = createContext<LayoutContextValue | null>(null);

const realTimer: Timer = (ms, callback) => {
  const id = globalThis.setTimeout(callback, ms);
  return () => globalThis.clearTimeout(id);
};

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface LayoutProviderProps {
  readonly initialSeed: ChartSeed;
  readonly linkOverrides?: ChartLinkOverrides;
  readonly timer?: Timer;
  readonly requestFrame?: (callback: () => void) => void;
  readonly children: ReactNode;
}

/** Provides `LayoutSession` and `ChartLinks` to the chart page and its toolbar controls. */
export function LayoutProvider({
  initialSeed,
  linkOverrides,
  timer = realTimer,
  requestFrame,
  children,
}: LayoutProviderProps) {
  const api = useApi();
  const limits = useLayoutLimits();
  const m = useMessages();
  const messagesRef = useRef(m);
  messagesRef.current = m;
  const timerRef = useRef(timer);
  timerRef.current = timer;
  const seedRef = useRef(initialSeed);
  const overridesRef = useRef(linkOverrides);

  const layoutApi = useMemo<LayoutApi>(
    () => ({
      listLayouts: (signal) => api.call(API_ROUTES.layout.listLayouts, {}, { signal }),
      getLayout: (id, signal) =>
        api.call(
          API_ROUTES.layout.getLayout,
          { params: { id } },
          signal === undefined ? {} : { signal },
        ),
      createLayout: (body) => api.call(API_ROUTES.layout.createLayout, { body }),
      updateLayout: (id, body, options) =>
        api.call(
          API_ROUTES.layout.updateLayout,
          { params: { id }, body },
          { keepalive: options?.leaving === true },
        ),
      renameLayout: (id, name) =>
        api.call(API_ROUTES.layout.renameLayout, { params: { id }, body: { name } }),
      duplicateLayout: (id, name) =>
        api.call(API_ROUTES.layout.duplicateLayout, {
          params: { id },
          body: name === undefined ? {} : { name },
        }),
      deleteLayout: async (id) => {
        await api.call(API_ROUTES.layout.deleteLayout, { params: { id } });
      },
    }),
    [api],
  );

  const [session] = useState(
    () =>
      new LayoutSession({
        api: layoutApi,
        timer: (ms, callback) => timerRef.current(ms, callback),
        initialSeed: seedRef.current,
        ...(overridesRef.current === undefined ? {} : { linkOverrides: overridesRef.current }),
        readLegacyPineInstances: readLegacyInstances,
        storage: browserStorage(),
        onActiveInstances: (instances) => useIndicatorsStore.getState().syncInstances(instances),
        messages: () => messagesRef.current,
        limits,
      }),
  );

  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);

  useEffect(() => {
    void session.start();
    // A page being left cancels an ordinary request: this save goes with keepalive.
    const flush = () => void session.flush({ leaving: true });
    const hidden = () => {
      if (globalThis.document?.visibilityState === 'hidden') flush();
    };
    globalThis.addEventListener?.('pagehide', flush);
    globalThis.document?.addEventListener('visibilitychange', hidden);
    return () => {
      globalThis.removeEventListener?.('pagehide', flush);
      globalThis.document?.removeEventListener('visibilitychange', hidden);
      session.dispose();
    };
  }, [session]);

  // While a change is not saved yet (or its save is out, or failed), leaving the page asks first:
  // a reload or a close within the save's wait, or a layout too big for a keepalive request,
  // would lose it.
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

  const activeLayoutId = state.active?.id ?? null;
  const requestFrameRef = useRef(requestFrame);
  requestFrameRef.current = requestFrame;

  // One `ChartLinks` coordinator per active layout: switching layouts starts a fresh hub.
  const links = useMemo(() => {
    // Depend on `activeLayoutId` so switching layouts gets a clean `ChartLinks` instance.
    void activeLayoutId;
    return new ChartLinks(
      requestFrameRef.current === undefined ? {} : { requestFrame: requestFrameRef.current },
    );
  }, [activeLayoutId]);

  const charts = useMemo(() => {
    void activeLayoutId;
    return new Map<ChartId, ChartEngine>();
  }, [activeLayoutId]);

  const registerChart = useCallback(
    (id: ChartId, chart: ChartEngine | null) => {
      if (chart === null) {
        charts.delete(id);
      } else {
        charts.set(id, chart);
      }
    },
    [charts],
  );

  useEffect(() => () => links.dispose(), [links]);

  const timeSync = state.active?.timeSync;
  const crosshair = state.active?.linking.crosshair;
  useEffect(() => {
    if (timeSync !== undefined) links.setTimeSync(timeSync);
  }, [links, timeSync]);
  useEffect(() => {
    if (crosshair !== undefined) links.setCrosshair(crosshair);
  }, [links, crosshair]);

  const value = useMemo<LayoutContextValue>(
    () => ({ session, state, links, charts, registerChart }),
    [session, state, links, charts, registerChart],
  );

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

/** Reads the active `LayoutSession`, its reactive state, and its `ChartLinks`. */
export function useLayoutSession(): LayoutContextValue {
  const ctx = useContext(LayoutContext);
  if (ctx === null) throw new Error('No LayoutProvider is above this.');
  return ctx;
}
