// Ported from DegenView src/pine/logs/mod.rs (GPL-3.0-only).
// The messages `log.info()`, `log.warning()` and `log.error()` write, handed over in batches.
import { z } from 'zod';
import { EpochMs } from '../base/index.ts';
import { SourceRange } from './source.ts';

/** `LogLevel`: which `log.*` function wrote the message. */
export const LOG_LEVELS = ['info', 'warning', 'error'] as const;
export const LogLevel = z.enum(LOG_LEVELS);
export type LogLevel = z.infer<typeof LogLevel>;

/** The data a message was written over when it was not the chart's own (`LogRequest`). */
export const LogRequest = z.object({
  /** `LogRequest::symbol`: the requested symbol as the script wrote it. */
  symbol: z.string(),
  /** `LogRequest::interval_seconds`: the requested bar length. */
  intervalSeconds: z.number().positive(),
});
export type LogRequest = z.infer<typeof LogRequest>;

/** One message (`LogEvent`). */
export const LogEvent = z.object({
  /** `LogEvent::sequence`: numbers every call of the run, including ones a limit dropped. */
  sequence: z.int().min(0),
  /** `LogEvent::level`. */
  level: LogLevel,
  /** `LogEvent::message`, formatted, cut to 4,096 characters (ending in `…`). */
  message: z.string(),
  /** `LogEvent::time_ms`: a historical bar's open time, or the wall clock on a realtime bar. */
  timeMs: EpochMs,
  /** `LogEvent::bar_time_ms`: open time of the bar the call ran on (a request's: the requested). */
  barTimeMs: EpochMs,
  /** `LogEvent::bar_index`: the chart bar's index; `null` inside a request. */
  barIndex: z.int().min(0).nullable(),
  /** `LogEvent::realtime`. */
  realtime: z.boolean(),
  /** `LogEvent::confirmed`. */
  confirmed: z.boolean(),
  /** `LogEvent::library`: the library (`user/Name/1`) that wrote it; `null` for the script. */
  library: z.string().nullable(),
  /** `LogEvent::range`: the `log.*()` call, in the script's or that library's source. */
  range: SourceRange,
  /** `LogEvent::request`: set when written inside a `request.*()` expression. */
  request: LogRequest.nullable(),
});
export type LogEvent = z.infer<typeof LogEvent>;

/**
 * The messages written since the last batch (`LogBatch`). A reader applies batches in order: one
 * whose `from` is not the last batch's `to` means a batch went missing, and `reset` that the run
 * started over, so either way what the reader held is stale.
 */
export const LogBatch = z
  .object({
    /** `LogBatch::reset`: the run started over (new source, inputs, symbol, theme or bars). */
    reset: z.boolean(),
    /** `LogBatch::from`: the first sequence number this batch covers. */
    from: z.int().min(0),
    /** `LogBatch::to`: one past the last; the next batch starts here. */
    to: z.int().min(0),
    /** `LogBatch::events`, by sequence. */
    events: z.array(LogEvent),
    /** `LogBatch::dropped`: messages of this range a limit dropped. */
    dropped: z.int().min(0),
  })
  .superRefine((batch, ctx) => {
    if (batch.to < batch.from) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'to comes before from' });
      return;
    }
    if (batch.events.length + batch.dropped > batch.to - batch.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['events'],
        message: 'more messages than the batch covers',
      });
    }
    let previous = batch.from - 1;
    for (const [index, event] of batch.events.entries()) {
      if (event.sequence <= previous || event.sequence >= batch.to) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'sequence'],
          message: 'sequences must rise within from..to',
        });
        return;
      }
      previous = event.sequence;
    }
  });
export type LogBatch = z.infer<typeof LogBatch>;
