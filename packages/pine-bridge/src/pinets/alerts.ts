// Ported from DegenView src/pine/builtins/alert/mod.rs (`message_context`,
// `exchange_prefix`, `interval_label`) (GPL-3.0-only).
// The realtime alert events of one update, taken from PineTS's `ctx.alerts` (`docs/pine-ts.md`
// §4.f): which events notify, the once-per-bar ledger, the message and the event itself.
import { type AlertMessageContext, renderAlertMessage } from '@md/core/alert/message';
import type { ScannedAlertSite } from '@md/pine-lang/scan';
import type { Candle } from '@md/protocol/base';
import {
  ALERT_FREQUENCIES,
  type AlertFrequency,
  type PineAlertEvent,
  type SymbolInfo,
} from '@md/protocol/pine';
import { exchangePrefixOf } from './security.ts';

/**
 * One entry of PineTS's `ctx.alerts`. Mirrors `Context.alerts`' item type, which TypeScript
 * `nodenext` cannot reach through `pinets`'s extensionless `.d.ts` imports. `message` is optional
 * here because an `alertcondition()` without one records whatever its argument evaluated to.
 */
export interface PineTsAlert {
  readonly type: string;
  readonly id: string;
  readonly message?: string;
  readonly title?: string;
  readonly freq?: string;
  readonly bar_index: number;
  readonly time: number;
}

/**
 * What one instance keeps between updates. `ctx.alerts` only grows, so `cursor` is how much of the
 * current context's list was already looked at; the ledger holds the `site|barOpenTime|frequency`
 * keys of the once-per-bar events handed over since the last rebuild; `nextId` numbers events.
 */
export interface AlertState {
  cursor: number;
  readonly ledger: Set<string>;
  nextId: number;
}

/** The state of a new instance: nothing seen, nothing handed over. */
export function createAlertState(): AlertState {
  return { cursor: 0, ledger: new Set(), nextId: 0 };
}

/**
 * Before reading a new PineTS context (a full run): its `ctx.alerts` starts empty, so the cursor
 * goes back to 0. A rebuild also forgets the once-per-bar events handed over; a full run done in
 * place of an incremental update keeps them, or a bar's once-per-bar alert would notify again. The
 * event counter is never reset, so ids stay unique within the instance.
 */
export function startOver(state: AlertState, rebuild: boolean): void {
  state.cursor = 0;
  if (rebuild) state.ledger.clear();
}

/** What `takeAlerts` reads: the run's context and what the update is. */
export interface AlertInput {
  /** The context's `ctx.alerts` after the run. */
  readonly alerts: readonly PineTsAlert[];
  /** The bar indexes the update ran as realtime (§4.h). */
  readonly emit: ReadonlySet<number>;
  /** The scanner's `alertSites`, in source order: an event's site is its index here. */
  readonly sites: readonly ScannedAlertSite[];
  /** The bars the run covered, indexed by bar index. */
  readonly bars: readonly Candle[];
  /** The bar length in seconds, for `{{interval}}`; `null` when the feed has none. */
  readonly barSeconds: number | null;
  /** The chart's market, for `{{ticker}}` and `{{exchange}}`. */
  readonly symbol: SymbolInfo;
  /** The run's clock. */
  readonly nowMs: number;
}

/**
 * The events of this update that notify, in the order PineTS recorded them (§4.f, steps 1 to 5).
 * Reads `ctx.alerts` from the cursor on and moves the cursor to its end, so an event is looked at
 * once per context: this is also §4.h.3's "cursor at `ctx.alerts.length` before `updateTail`".
 */
export function takeAlerts(state: AlertState, input: AlertInput): PineAlertEvent[] {
  const siteOf = new Map(input.sites.map((site, index) => [site.pinetsId, index]));
  const events: PineAlertEvent[] = [];
  const fresh = input.alerts.slice(state.cursor);
  state.cursor = input.alerts.length;
  for (const alert of fresh) {
    if (!input.emit.has(alert.bar_index)) continue;
    const site = siteOf.get(alert.id);
    if (site === undefined) continue;
    const bar = input.bars[alert.bar_index];
    // PineTS records events only for bars it ran, which are the run's bars; one outside them
    // could be neither timed nor confirmed.
    if (bar === undefined) continue;
    const isCondition = alert.type === 'alertcondition';
    const frequency: AlertFrequency = isCondition ? 'all' : alertFrequency(alert.freq);
    if (frequency !== 'all') {
      const key = `${site}|${bar.openTime}|${frequency}`;
      if (state.ledger.has(key)) continue;
      state.ledger.add(key);
    }
    const message = isCondition
      ? renderAlertMessage(conditionTemplate(alert), messageContext(input, bar))
      : (alert.message ?? '');
    events.push({
      id: state.nextId,
      site,
      bar: alert.bar_index,
      time: bar.openTime,
      message,
      frequency,
      isRealtime: true,
      isConfirmed: bar.closeTime <= input.nowMs,
    });
    state.nextId += 1;
  }
  return events;
}

const FREQUENCIES: ReadonlySet<string> = new Set(ALERT_FREQUENCIES);

/**
 * An `alert()`'s `freq` as PineTS recorded it. PineTS passes `alert.freq_*` through as `all`,
 * `once_per_bar` or `once_per_bar_close`; with no `freq`, or one that names none of them,
 * the call is `alert()`'s default, `once_per_bar`.
 */
function alertFrequency(freq: string | undefined): AlertFrequency {
  return freq !== undefined && FREQUENCIES.has(freq) ? (freq as AlertFrequency) : 'once_per_bar';
}

/** `alertcondition()`'s template: its message when it has one, else its title. */
function conditionTemplate(alert: PineTsAlert): string {
  return alert.message !== undefined && alert.message !== '' ? alert.message : (alert.title ?? '');
}

/** `message_context`: the values `{{ticker}}`, `{{close}}` and the rest mean on `bar`. */
function messageContext(input: AlertInput, bar: Candle): AlertMessageContext {
  const interval = input.barSeconds === null ? null : intervalLabel(input.barSeconds);
  return {
    ticker: input.symbol.ticker,
    // `SymbolInfo` guarantees a `SLUG:` prefix, so the exchange is never empty here.
    exchange: exchangePrefixOf(input.symbol.tickerId).toUpperCase(),
    interval: interval ?? undefined,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    timeMs: bar.openTime,
    nowMs: input.nowMs,
  };
}

const DAY_SECONDS = 86_400;

/**
 * `interval_label`: TradingView's name for a bar length, whole minutes (`60`) under a day, then
 * `D`, `W`, `M`, `3M`, `12M` by days rounded, else `ND`; `null` under a minute.
 */
export function intervalLabel(barSeconds: number): string | null {
  if (barSeconds < 60) return null;
  if (barSeconds < DAY_SECONDS) return String(Math.trunc(barSeconds / 60));
  const days = Math.round(barSeconds / DAY_SECONDS);
  if (days === 1) return 'D';
  if (days === 7) return 'W';
  if (days >= 28 && days <= 31) return 'M';
  if (days >= 88 && days <= 93) return '3M';
  if (days >= 360 && days <= 370) return '12M';
  return `${days}D`;
}
