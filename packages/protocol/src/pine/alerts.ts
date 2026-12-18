// Ported from DegenView src/pine/builtins/alert/{call.rs,frequency.rs} and
// src/pine/runtime/state.rs (`AlertEvent`) (GPL-3.0-only).
// `alert()` and `alertcondition()`: where a script calls them, and the events they fire.
import { z } from 'zod';
import { EpochMs } from '../base/index.ts';
import { SourceRange } from './source.ts';

/**
 * `AlertFrequency` (`alert.freq_*`): `all` fires on every execution that reaches the call,
 * `once_per_bar` on the first one of each bar, `once_per_bar_close` only on a bar's closing one.
 */
export const ALERT_FREQUENCIES = ['all', 'once_per_bar', 'once_per_bar_close'] as const;
export const AlertFrequency = z.enum(ALERT_FREQUENCIES);
export type AlertFrequency = z.infer<typeof AlertFrequency>;

/** One `alert()` or `alertcondition()` call in a script's source (`AlertCallSite`). */
export const AlertCallSite = z.object({
  /** `AlertCallSite::frequency`; `null` when the script computes it, so only a run can say. */
  frequency: AlertFrequency.nullable(),
  /** `AlertCallSite::is_condition`: `alertcondition()` rather than `alert()`. */
  isCondition: z.boolean(),
  /** `AlertCallSite::range`: the call in the script's source. */
  range: SourceRange,
  /** `AlertCallSite::title`: an `alertcondition()` title, when it is a plain string literal. */
  title: z.string().nullable(),
  /** `AlertCallSite::message`: the message, when it is a plain string literal. */
  message: z.string().nullable(),
});
export type AlertCallSite = z.infer<typeof AlertCallSite>;

/**
 * An `alert()` or `alertcondition()` that fired during a run (`AlertEvent`). A run hands over
 * only the realtime ones: historical executions never notify.
 */
export const PineAlertEvent = z.object({
  /** `AlertEvent::id`: the engine's handle for the event, unique within the instance. */
  id: z.int().min(0),
  /** `AlertEvent::site`: the call-site key, so one call fires once per bar when asked to. */
  site: z.int().min(0),
  /** `AlertEvent::bar`: the chart bar index it fired on. */
  bar: z.int().min(0),
  /** `AlertEvent::time`: that bar's open time. */
  time: EpochMs,
  /** `AlertEvent::message`: the text, with `alertcondition()` placeholders filled. */
  message: z.string(),
  /** `AlertEvent::frequency`. */
  frequency: AlertFrequency,
  /** `AlertEvent::is_realtime`: the execution ran on a realtime bar. */
  isRealtime: z.boolean(),
  /** `AlertEvent::is_confirmed`: the execution was the bar's closing one. */
  isConfirmed: z.boolean(),
});
export type PineAlertEvent = z.infer<typeof PineAlertEvent>;
