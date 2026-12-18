// Ported from DegenView src/model/overlay/mod.rs (GPL-3.0-only).
// Comparison overlays: pure operations over `@md/protocol/layout`'s `CompareOverlay` list.
//
// An overlay is not a chart, an indicator or a script: it is owned by one chart, has a stable
// `OverlayId`, and never changes what a script, an alert, a drawing or a paper order reads.
//
// Protocol differences: DegenView uses numeric `OverlayId(u64)`, `InstrumentId` (field name
// `instrument`), and `#RRGGBB` hex strings for `color`. `@md/protocol/layout`'s `CompareOverlay`
// uses string `OverlayId`, `MarketRef` (field name `market`), and `PackedColor` (`0xRRGGBBAA`).
// Callers may inject an id generator when adding overlays; by default sequential integer strings
// (`"1"`, `"2"`, …) are assigned so ids stay stable and never reuse a lower slot while a higher
// numeric id lives. Layouts are validated strictly with `@md/protocol/layout`.
import type { MarketRef, PackedColor } from '@md/protocol/base';
import {
  type CompareOverlay,
  type LineDash,
  OVERLAY_WIDTH_LIMITS,
  type OverlayId,
  type OverlayScale,
  type PriceSource,
} from '@md/protocol/layout';
import {
  baseAsset,
  canonicalMarket,
  displaySymbol,
  marketKey,
  quoteAsset,
} from '../../market/instrument/index.ts';
import { clamp } from '../canvas/numbers.ts';

/**
 * The palette new overlays take their colour from, in order (`PALETTE`), packed as opaque
 * `0xRRGGBBAA` `PackedColor` values.
 */
export const OVERLAY_PALETTE: readonly PackedColor[] = [
  0x2962ffff, 0xff9800ff, 0xbf5af2ff, 0x00bcd4ff, 0xff375fff, 0xffd60aff, 0x30d158ff, 0x8e8e93ff,
] as const;

/** Default line width for a new overlay, in points (`DEFAULT_WIDTH`). */
export const DEFAULT_OVERLAY_WIDTH = 1.5;

/** The chart's own scale (`OverlayScale::Main`). */
export const OVERLAY_MAIN_SCALE: OverlayScale = Object.freeze({ kind: 'main' });

/** The chart's own scale at the market's own price, never rebased. Not in DegenView. */
export const OVERLAY_PRICE_SCALE: OverlayScale = Object.freeze({ kind: 'price' });

/** Clamps a finite overlay width into `OVERLAY_WIDTH_LIMITS`; non-finite falls back to default. */
export function sanitizeOverlayWidth(width: number): number {
  return Number.isFinite(width)
    ? clamp(width, OVERLAY_WIDTH_LIMITS.min, OVERLAY_WIDTH_LIMITS.max)
    : DEFAULT_OVERLAY_WIDTH;
}

/** The name the legend shows (`ChartOverlay::name`). */
export function overlayName(overlay: CompareOverlay): string {
  return overlay.title ?? displaySymbol(overlay.market.source, overlay.market.symbol);
}

/** The group id of an overlay on its own scale, or `null` on the main scale (`ChartOverlay::group`). */
export function overlayGroup(overlay: CompareOverlay): OverlayId | null {
  return overlay.scale.kind === 'own' ? overlay.scale.group : null;
}

/** Structural equality of two `OverlayScale` values. */
export function sameOverlayScale(a: OverlayScale, b: OverlayScale): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  return a.kind !== 'own' || (b.kind === 'own' && a.group === b.group);
}

/** How an add was answered (`AddOutcome`). */
export type AddOverlayOutcome =
  | { readonly kind: 'added'; readonly id: OverlayId }
  | { readonly kind: 'duplicate'; readonly id: OverlayId }
  | { readonly kind: 'main_market' };

/** Where an overlay moves in the visual order; later overlays are drawn on top (`Move`). */
export const OVERLAY_MOVES = ['forward', 'backward', 'to_front', 'to_back'] as const;
export type OverlayMove = (typeof OVERLAY_MOVES)[number];

/** What an overlay's scale is being set to (`ScaleChoice`). */
export type ScaleChoice =
  | { readonly kind: 'main' }
  | { readonly kind: 'price' }
  | { readonly kind: 'own' }
  | { readonly kind: 'shared_with'; readonly target: OverlayId };

/**
 * One edit of a chart's overlays, by the id of the overlay it names (`OverlayCommand`). Every
 * surface that changes overlays sends one of these.
 */
export type OverlayCommand =
  | { readonly kind: 'remove'; readonly id: OverlayId }
  | { readonly kind: 'remove_all' }
  | { readonly kind: 'set_visible'; readonly id: OverlayId; readonly visible: boolean }
  | { readonly kind: 'set_color'; readonly id: OverlayId; readonly color: PackedColor }
  | { readonly kind: 'set_width'; readonly id: OverlayId; readonly width: number }
  | { readonly kind: 'set_dash'; readonly id: OverlayId; readonly dash: LineDash }
  | { readonly kind: 'set_source'; readonly id: OverlayId; readonly source: PriceSource }
  | { readonly kind: 'set_scale'; readonly id: OverlayId; readonly choice: ScaleChoice }
  | { readonly kind: 'set_label'; readonly id: OverlayId; readonly showLabel: boolean }
  | { readonly kind: 'move'; readonly id: OverlayId; readonly to: OverlayMove }
  | { readonly kind: 'set_all_visible'; readonly visible: boolean };

/** Options when adding an overlay; callers may inject an `id` or `nextId` generator. */
export interface AddOverlayOptions {
  readonly title?: string;
  readonly id?: OverlayId;
  readonly nextId?: () => OverlayId;
  /** The scale it is drawn against; the chart's own scale, rebased, unless given. */
  readonly scale?: OverlayScale;
  /**
   * The colours it may take, in order, the first unused one (`OVERLAY_PALETTE` unless given): the
   * app's theme may have its own. Not in DegenView.
   */
  readonly palette?: readonly PackedColor[];
}

/** Result of adding a market to an overlay list. */
export interface AddOverlayResult {
  readonly overlays: CompareOverlay[];
  readonly outcome: AddOverlayOutcome;
}

/** Result of removing an overlay from an overlay list. */
export interface RemoveOverlayResult {
  readonly overlays: CompareOverlay[];
  readonly removed: CompareOverlay | null;
}

/** Result of editing an overlay list. */
export interface OverlayEditResult {
  readonly overlays: CompareOverlay[];
  readonly changed: boolean;
}

/** Finds an overlay by id (`OverlayList::get`). */
export function findOverlay(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
): CompareOverlay | undefined {
  return overlays.find((overlay) => overlay.id === id);
}

/** Finds an overlay's visual index by id, or `-1` when absent (`OverlayList::position`). */
export function overlayIndex(overlays: readonly CompareOverlay[], id: OverlayId): number {
  return overlays.findIndex((overlay) => overlay.id === id);
}

/**
 * An id no overlay of this chart has, one above the highest positive integer id currently in
 * `overlays` (`OverlayList::next_id`).
 */
export function nextOverlayId(overlays: readonly CompareOverlay[]): OverlayId {
  let highest = 0;
  for (const overlay of overlays) {
    if (/^[1-9]\d*$/.test(overlay.id)) {
      const parsed = Number.parseInt(overlay.id, 10);
      if (Number.isSafeInteger(parsed) && parsed > highest) {
        highest = parsed;
      }
    }
  }
  return String(highest + 1);
}

/**
 * The first colour of `palette` no overlay uses; every colour taken, the palette cycles
 * (`OverlayList::next_color`). An empty palette is `OVERLAY_PALETTE`.
 */
export function nextOverlayColor(
  overlays: readonly CompareOverlay[],
  palette: readonly PackedColor[] = OVERLAY_PALETTE,
): PackedColor {
  const colours = palette.length > 0 ? palette : OVERLAY_PALETTE;
  const unused = colours.find((color) => !overlays.some((overlay) => overlay.color === color));
  if (unused !== undefined) {
    return unused;
  }
  const fallback = colours[overlays.length % colours.length];
  return fallback ?? OVERLAY_PALETTE[0] ?? 0x2962ffff;
}

/** The dollar's stablecoins: a price in any of them is a price in dollars. */
const DOLLAR_COINS: ReadonlySet<string> = new Set([
  'USDT',
  'USDC',
  'FDUSD',
  'BUSD',
  'TUSD',
  'USDP',
  'DAI',
  'USD1',
  'USDE',
  'USDF',
  'PYUSD',
]);

/**
 * The asset a market trades and the one it is priced in, when its symbol spells both out. The
 * market's canonical spelling already names Kraken's assets by their common tickers (`XBT/USD` is
 * `BTC/USD`).
 */
function pairOf(ref: MarketRef): { readonly base: string; readonly quote: string } | null {
  const market = canonicalMarket(ref);
  const quote = quoteAsset(market.source, market.symbol);
  if (quote === undefined) return null;
  return {
    base: baseAsset(market.source, market.symbol),
    quote: DOLLAR_COINS.has(quote) ? 'USD' : quote,
  };
}

/**
 * The scale a market compared on `main`'s chart starts on. The same asset priced in the same
 * money (BTCUSDT on Kraken over BTCUSDT on Binance, or over BTC-USD on Coinbase: the dollar's
 * stablecoins count as the dollar) trades at the same price, so it is drawn at its own price on
 * the chart's axis, where the gap between the two is what shows. Any other market is rebased, so
 * the two read as changes. Not in DegenView, where every market is rebased.
 */
export function defaultOverlayScale(main: MarketRef, market: MarketRef): OverlayScale {
  const own = pairOf(main);
  const other = pairOf(market);
  return own !== null && other !== null && own.base === other.base && own.quote === other.quote
    ? OVERLAY_PRICE_SCALE
    : OVERLAY_MAIN_SCALE;
}

/**
 * Adds `market` on top, unless it is the chart's own market (`main`) or already here
 * (`OverlayList::add`). Markets are compared by `marketKey`, so `BTC` and `btcusdt` are one.
 */
export function addOverlay(
  overlays: readonly CompareOverlay[],
  main: MarketRef,
  market: MarketRef,
  options?: AddOverlayOptions,
): AddOverlayResult {
  const key = marketKey(market);
  if (marketKey(main) === key) {
    return { overlays: [...overlays], outcome: { kind: 'main_market' } };
  }
  const existing = overlays.find((overlay) => marketKey(overlay.market) === key);
  if (existing !== undefined) {
    return { overlays: [...overlays], outcome: { kind: 'duplicate', id: existing.id } };
  }
  const id = options?.id ?? options?.nextId?.() ?? nextOverlayId(overlays);
  const color = nextOverlayColor(overlays, options?.palette);
  const next: CompareOverlay = {
    id,
    market: { source: market.source, symbol: market.symbol },
    ...(options?.title !== undefined && { title: options.title }),
    visible: true,
    color,
    width: DEFAULT_OVERLAY_WIDTH,
    dash: 'solid',
    source: 'close',
    scale: options?.scale ?? OVERLAY_MAIN_SCALE,
    showLabel: true,
  };
  return {
    overlays: [...overlays, next],
    outcome: { kind: 'added', id },
  };
}

/** Removes the overlay with `id`, returning the removed entry or `null` (`OverlayList::remove`). */
export function removeOverlay(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
): RemoveOverlayResult {
  const at = overlayIndex(overlays, id);
  if (at === -1) {
    return { overlays: [...overlays], removed: null };
  }
  const removed = overlays[at] ?? null;
  return {
    overlays: [...overlays.slice(0, at), ...overlays.slice(at + 1)],
    removed,
  };
}

function editOverlay(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
  update: (overlay: CompareOverlay) => CompareOverlay | null,
): OverlayEditResult {
  const at = overlayIndex(overlays, id);
  if (at === -1) {
    return { overlays: [...overlays], changed: false };
  }
  const current = overlays[at];
  if (current === undefined) {
    return { overlays: [...overlays], changed: false };
  }
  const updated = update(current);
  if (updated === null) {
    return { overlays: [...overlays], changed: false };
  }
  const next = [...overlays];
  next[at] = updated;
  return { overlays: next, changed: true };
}

/** Shows or hides `id` (`OverlayList::set_visible`). */
export function setOverlayVisible(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
  visible: boolean,
): OverlayEditResult {
  return editOverlay(overlays, id, (overlay) =>
    overlay.visible === visible ? null : { ...overlay, visible },
  );
}

/** Sets `id`'s width, clamped to `OVERLAY_WIDTH_LIMITS` (`OverlayList::set_width`). */
export function setOverlayWidth(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
  width: number,
): OverlayEditResult {
  const cleaned = sanitizeOverlayWidth(width);
  return editOverlay(overlays, id, (overlay) =>
    overlay.width === cleaned ? null : { ...overlay, width: cleaned },
  );
}

/**
 * Sets `id`'s scale (`OverlayList::set_scale`). `shared_with` an overlay on the main scale puts
 * this one there too; an unknown target changes nothing.
 */
export function setOverlayScale(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
  choice: ScaleChoice,
): OverlayEditResult {
  let scale: OverlayScale;
  switch (choice.kind) {
    case 'main':
      scale = OVERLAY_MAIN_SCALE;
      break;
    case 'price':
      scale = OVERLAY_PRICE_SCALE;
      break;
    case 'own':
      scale = { kind: 'own', group: id };
      break;
    case 'shared_with': {
      const other = findOverlay(overlays, choice.target);
      if (other === undefined) {
        return { overlays: [...overlays], changed: false };
      }
      scale = other.scale;
      break;
    }
  }
  return editOverlay(overlays, id, (overlay) =>
    sameOverlayScale(overlay.scale, scale) ? null : { ...overlay, scale },
  );
}

/** Moves an overlay in visual order; `changed: false` when already there or unknown (`reorder`). */
export function reorderOverlay(
  overlays: readonly CompareOverlay[],
  id: OverlayId,
  to: OverlayMove,
): OverlayEditResult {
  const from = overlayIndex(overlays, id);
  if (from === -1) {
    return { overlays: [...overlays], changed: false };
  }
  const last = overlays.length - 1;
  let target: number;
  switch (to) {
    case 'forward':
      target = Math.min(from + 1, last);
      break;
    case 'backward':
      target = Math.max(from - 1, 0);
      break;
    case 'to_front':
      target = last;
      break;
    case 'to_back':
      target = 0;
      break;
  }
  if (target === from) {
    return { overlays: [...overlays], changed: false };
  }
  const moved = overlays[from];
  if (moved === undefined) {
    return { overlays: [...overlays], changed: false };
  }
  const next = [...overlays.slice(0, from), ...overlays.slice(from + 1)];
  next.splice(target, 0, moved);
  return { overlays: next, changed: true };
}

/**
 * Applies `command` and reports whether anything changed (`OverlayList::apply`). A name that is
 * not here, or a value the overlay already has, changes nothing.
 */
export function applyOverlayCommand(
  overlays: readonly CompareOverlay[],
  command: OverlayCommand,
): OverlayEditResult {
  switch (command.kind) {
    case 'remove': {
      const result = removeOverlay(overlays, command.id);
      return { overlays: result.overlays, changed: result.removed !== null };
    }
    case 'remove_all':
      return { overlays: [], changed: overlays.length > 0 };
    case 'set_visible':
      return setOverlayVisible(overlays, command.id, command.visible);
    case 'set_width':
      return setOverlayWidth(overlays, command.id, command.width);
    case 'set_scale':
      return setOverlayScale(overlays, command.id, command.choice);
    case 'move':
      return reorderOverlay(overlays, command.id, command.to);
    case 'set_color':
      return editOverlay(overlays, command.id, (overlay) =>
        overlay.color === command.color ? null : { ...overlay, color: command.color },
      );
    case 'set_dash':
      return editOverlay(overlays, command.id, (overlay) =>
        overlay.dash === command.dash ? null : { ...overlay, dash: command.dash },
      );
    case 'set_source':
      return editOverlay(overlays, command.id, (overlay) =>
        overlay.source === command.source ? null : { ...overlay, source: command.source },
      );
    case 'set_label':
      return editOverlay(overlays, command.id, (overlay) =>
        overlay.showLabel === command.showLabel
          ? null
          : { ...overlay, showLabel: command.showLabel },
      );
    case 'set_all_visible': {
      let changed = false;
      const next = overlays.map((overlay) => {
        if (overlay.visible !== command.visible) {
          changed = true;
          return { ...overlay, visible: command.visible };
        }
        return overlay;
      });
      return { overlays: next, changed };
    }
  }
}

/**
 * The markets that need candles: every overlay, hidden ones included, so showing one is instant
 * (`OverlayList::instruments`).
 */
export function overlayMarkets(overlays: readonly CompareOverlay[]): MarketRef[] {
  return overlays.map((overlay) => overlay.market);
}
