// Ported from DegenView src/host/alert/mod.rs (`dispatch_pine`, `pine_alert_dedupe_key`) and
// src/pine/builtins/alert/frequency.rs (`pine_name`) (GPL-3.0-only).
// Which of a run's `alert()` and `alertcondition()` events a Pine alert notifies, and the firing
// it hands the sink for each.
import { MAX_ALERT_MESSAGE_CHARS, type PineAlert } from '@md/protocol/alert';
import type { EpochMs } from '@md/protocol/base';
import type { AlertFrequency, PineAlertEvent } from '@md/protocol/pine';
import type { AlertFiring } from '../../contracts/alerts.ts';
import { clip } from './subscription.ts';

/** A Pine alert's firing as the sink takes it. */
export type PineAlertFiring = Extract<AlertFiring, { readonly kind: 'pine' }>;

/** `AlertFrequency::pine_name`: the Pine constant of each frequency. */
export const PINE_FREQUENCY_NAMES = {
  all: 'alert.freq_all',
  once_per_bar: 'alert.freq_once_per_bar',
  once_per_bar_close: 'alert.freq_once_per_bar_close',
} as const satisfies Readonly<Record<AlertFrequency, string>>;

/** Whether an event notifies, and the key that admits it once (none for `alert.freq_all`). */
export type Admission =
  | { readonly admitted: false }
  | { readonly admitted: true; readonly dedupeKey?: string };

const REFUSED: Admission = { admitted: false };

/**
 * Whether `event` notifies for `alert`. A historical execution never does (`dispatch_pine` skips
 * them). Without a frequency of its own, the alert follows each call's: a once-per-bar call is
 * keyed by alert, call site, bar and frequency (`pine_alert_dedupe_key`), so the bar's event is
 * recorded once even across a restart, and an `alert.freq_all` call is not keyed at all. `once`
 * keys the same way; firing spends the alert. Ours: `once_per_bar` admits one event per bar for the
 * whole alert, whichever call raised it, and `once_per_bar_close` only events of a bar's closing
 * execution, one per bar.
 */
export function admission(
  alert: Pick<PineAlert, 'id' | 'frequency'>,
  event: PineAlertEvent,
): Admission {
  if (!event.isRealtime) return REFUSED;
  switch (alert.frequency) {
    case undefined:
    case 'once':
      return event.frequency === 'all'
        ? { admitted: true }
        : {
            admitted: true,
            dedupeKey: `${alert.id}|${event.site}|${event.time}|${PINE_FREQUENCY_NAMES[event.frequency]}`,
          };
    case 'once_per_bar':
      return {
        admitted: true,
        dedupeKey: `${alert.id}|alert|${event.time}|${PINE_FREQUENCY_NAMES.once_per_bar}`,
      };
    case 'once_per_bar_close':
      return event.isConfirmed
        ? {
            admitted: true,
            dedupeKey: `${alert.id}|alert|${event.time}|${PINE_FREQUENCY_NAMES.once_per_bar_close}`,
          }
        : REFUSED;
  }
}

/** The notification title: the script, the market and the timeframe ("RSI Cross · BTCUSDT · 1h"). */
export function pineAlertTitle(
  alert: Pick<PineAlert, 'scriptName' | 'market' | 'timeframe'>,
): string {
  return `${alert.scriptName} · ${alert.market.symbol} · ${alert.timeframe}`;
}

/**
 * The firing of `event` for `alert`, judged at `at`: the alert as firing leaves it (spent when it
 * fires `once`, with `lastTriggeredAt`) at the revision it was read at, and the event with what
 * the script raised.
 */
export function firingOf(
  alert: PineAlert,
  event: PineAlertEvent,
  at: EpochMs,
  dedupeKey: string | undefined,
): PineAlertFiring {
  const { revision, error: _error, ...rest } = alert;
  return {
    kind: 'pine',
    alert: {
      ...rest,
      state: alert.frequency === 'once' ? 'triggered' : alert.state,
      lastTriggeredAt: at,
    },
    basedOn: revision,
    event: {
      kind: 'pine',
      at,
      origin: 'live',
      title: pineAlertTitle(alert),
      message: clip(event.message, MAX_ALERT_MESSAGE_CHARS * 4),
      alertId: alert.id,
      market: alert.market,
      timeframe: alert.timeframe,
      scriptName: alert.scriptName,
      barTime: event.time,
    },
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
  };
}
