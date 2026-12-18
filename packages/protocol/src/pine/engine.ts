// Ported from DegenView src/pine/runtime/{execution.rs,support.rs},
// src/pine/outputs/style_overrides.rs and src/model/pine/instance.rs (GPL-3.0-only).
// The Pine engine's operations as JSON requests and responses: the wire contract of the Rust
// engine this repository ran until F-01, which the protocol fixtures still record. Bars travel beside the JSON as one little-endian Float64Array block (`BAR_STRIDE`
// values per bar, `@md/protocol/base`), never inside it.
import { type ZodType, z } from 'zod';
import { BAR_STRIDE, EpochMs, PackedColor, Timeframe } from '../base/index.ts';
import { PineAlertEvent } from './alerts.ts';
import { FullOutputDelta, OutputDelta } from './delta.ts';
import { LogBatch } from './logs.ts';
import { OutputId } from './outputs.ts';
import { BuiltinCatalog, CompileResult, Declaration, InputValues } from './program.ts';
import { Diagnostic, LibraryPath, PineSource } from './source.ts';
import { ChartTheme, SymbolInfo } from './symbol.ts';

/**
 * The version of this contract. The engine reports its own in `version`; a host refuses an engine
 * whose `abi` differs, because the shapes here would not match what it sends.
 */
export const PINE_ABI_VERSION = 1;

/** A feed of bars inside the engine, named by the host when it creates one. */
export const FeedId = z.string().min(1).max(64);
export type FeedId = z.infer<typeof FeedId>;

/** A script instance inside the engine, named by the host when it creates one. */
export const InstanceId = z.string().min(1).max(64);
export type InstanceId = z.infer<typeof InstanceId>;

/**
 * A block of bars: `BAR_STRIDE` doubles per bar in `BAR_FIELDS` order, oldest first. A run treats
 * a bar as closed once `nowMs` reaches its close time (`ExecutionController::update`); the forming
 * bar of a price-based chart, whose close cannot be known, carries `UNCONFIRMED_CLOSE_TIME`.
 */
export const BarBlock = z
  .instanceof(Float64Array)
  .refine((bars) => bars.length % BAR_STRIDE === 0, `a bar block holds ${BAR_STRIDE} values a bar`);
export type BarBlock = z.infer<typeof BarBlock>;

/** The engine build (`version`). */
export const EngineVersion = z.object({
  /** Ours: the contract version the engine speaks; see `PINE_ABI_VERSION`. */
  abi: z.int().min(1),
  /** Ours: the last commit of this repository that changed the engine's sources. */
  engineCommit: z.string().regex(/^[0-9a-f]{7,40}$/, 'not a commit hash'),
});
export type EngineVersion = z.infer<typeof EngineVersion>;

/** Memory and object counts (`stats`); ours, for the host's limits and diagnostics. */
export const EngineStats = z.object({
  /** Ours: the engine's linear memory, in bytes. */
  memoryBytes: z.int().min(0),
  /** Ours: feeds alive. */
  feeds: z.int().min(0),
  /** Ours: instances alive. */
  instances: z.int().min(0),
  /** Ours: bars held across all feeds. */
  bars: z.int().min(0),
});
export type EngineStats = z.infer<typeof EngineStats>;

/**
 * `chart.left_visible_bar_time` and `chart.right_visible_bar_time`: the open times of the first and
 * last visible bars (`Option<(i64, i64)>`); `null` reads the first and last bar's.
 */
export const VisibleRange = z
  .tuple([EpochMs, EpochMs])
  .nullable()
  .refine((range) => range === null || range[0] <= range[1], 'the range ends before it starts');
export type VisibleRange = z.infer<typeof VisibleRange>;

// MARK: request.security data

/** The time a chart's bars cover (`ChartSpan`): how far back a series of finer bars must reach. */
export const ChartSpan = z
  .object({
    /** `ChartSpan::start_ms`: the first bar's open time. */
    startMs: EpochMs,
    /** `ChartSpan::end_ms`: the end of the last bar. */
    endMs: EpochMs,
    /** `ChartSpan::spacing_ms`: the chart's bar length. */
    spacingMs: z.int().min(0),
  })
  .refine((span) => span.startMs <= span.endMs, 'the span ends before it starts');
export type ChartSpan = z.infer<typeof ChartSpan>;

/**
 * A series `request.security` (or `request.security_lower_tf`, `request.footprint`) needs that the
 * chart does not carry (`SecurityKey`, plus the span `SecurityDataProvider::candles_over` gets).
 */
export const SecurityRequest = z.object({
  /**
   * `SecurityKey::symbol`: `BINANCE:ETHUSDT`, or a bare `ETHUSDT` (which DegenView reads as
   * Binance's). Always a plain symbol: the engine applies a `ticker.*()` construction (`@renko(...)`,
   * `model::chart::synthetic::ticker`) itself and asks the host only for the plain candles.
   */
  symbol: z.string().min(1),
  /** `SecurityKey::interval`: the requested bar length in seconds, Pine's month being 30 days. */
  intervalSeconds: z.number().positive(),
  /**
   * Ours: the same length as a timeframe to fetch (`pine::time::bucket::timeframe_of`); `null`
   * when it is none (under a minute, or not whole minutes), which the host answers with no data.
   */
  timeframe: Timeframe.nullable(),
  /** `SecurityKey::recent_bars`: `calc_bars_count` of a lower-timeframe request; 0 is every bar. */
  recentBars: z.int().min(0),
  /** `candles_over(_, chart)`: the chart's span; `null` for a plain `candles` request. */
  span: ChartSpan.nullable(),
});
export type SecurityRequest = z.infer<typeof SecurityRequest>;

/**
 * Where one requested series sits in `security_provide`'s bar block: the request echoed as the
 * engine sent it, with the bars `offset .. offset + len` (counted in bars). `len` 0 says the host
 * has nothing for it (`SecurityDataProvider` returning `None`).
 */
export const SecuritySeries = SecurityRequest.extend({
  /** Ours: the series' first bar in the block. */
  offset: z.int().min(0),
  /** Ours: how many bars it has; closed bars only, oldest first. */
  len: z.int().min(0),
});
export type SecuritySeries = z.infer<typeof SecuritySeries>;

// MARK: Style

/**
 * `StyleKind::raw_value`: the kinds of output the Style section lists, spelled as the override
 * keys spell them (so not snake_case: `candlewick`, `bgcolor`).
 */
export const STYLE_KINDS = [
  'plot',
  'hline',
  'fill',
  'marker',
  'candle',
  'candlewick',
  'candleborder',
  'bgcolor',
  'barcolor',
] as const;
export const StyleKind = z.enum(STYLE_KINDS);
export type StyleKind = z.infer<typeof StyleKind>;

/** `StyleAttribute::raw_value`: what a user can change about one output. */
export const STYLE_ATTRIBUTES = ['visible', 'color', 'width'] as const;
export const StyleAttribute = z.enum(STYLE_ATTRIBUTES);
export type StyleAttribute = z.infer<typeof StyleAttribute>;

/**
 * A chart instance's style choices (`StyleOverrides`' raw map, `PineInstance::style_overrides`):
 * `"<kind>.<outputId>.<attribute>"` to a value. `visible` is stored only as `"false"`, `color` as
 * eight hex digits `RRGGBBAA`, `width` as an integer (clamped to 1–20). A missing key leaves the
 * output as the script has it; a key or value the engine cannot read is ignored.
 */
export const StyleOverrides = z.record(z.string().min(1).max(200), z.string().max(200));
export type StyleOverrides = z.infer<typeof StyleOverrides>;

/** One line of the Style section: an output a user can hide, recolour or thicken (`StyleRow`). */
export const StyleRow = z.object({
  /** `StyleRow::kind`. */
  kind: StyleKind,
  /** `StyleRow::output_id`: the output's call-site key; `kind.outputId` prefixes its keys. */
  outputId: OutputId,
  /** `StyleRow::title`: the output's title, or `Plot 2`, `Level 1`, … when it has none. */
  title: z.string(),
  /** `StyleRow::default_color`: the script's colour when it is one fixed colour; else `null`. */
  defaultColor: PackedColor.nullable(),
  /** `StyleRow::default_width`: the line width, for the plot styles that draw a line. */
  defaultWidth: z.int().min(0).nullable(),
});
export type StyleRow = z.infer<typeof StyleRow>;

// MARK: Instances

/**
 * How a script instance runs over a feed (the arguments of `ExecutionController::new` and its
 * `with_*` builders, plus the chart instance's `style_overrides`).
 */
export const InstanceSpec = z.object({
  /** Ours: the feed whose bars the instance runs over. */
  feed: FeedId,
  /** `PineInstance::source`. */
  source: PineSource,
  /** `PineInstance::inputs`: overrides by input id; a missing one runs at its default. */
  inputs: InputValues,
  /** `ExecutionController::with_theme`. */
  theme: ChartTheme,
  /** `ExecutionController::with_alert_mode`: `runtime.calculation.mode` reads as the alert mode. */
  alertMode: z.boolean(),
  /** `ExecutionController::with_logs`: keep `log.*()` messages and hand them over. */
  logs: z.boolean(),
  /** `PineInstance::style_overrides`, applied to every output the instance hands over. */
  styleOverrides: StyleOverrides,
  /** `ExecutionController::new(…, visible_range, …)`: the visible range at the start. */
  visibleRange: VisibleRange,
});
export type InstanceSpec = z.infer<typeof InstanceSpec>;

/** What `instance_create` answers: the instance's declaration, or why it cannot run. */
export const CreateResult = z.discriminatedUnion('kind', [
  z.object({
    /** Ours: the instance exists and runs on `instance_run`. */
    kind: z.literal('created'),
    /** `CompiledProgram::declaration` of the instance's script. */
    declaration: Declaration,
  }),
  z.object({
    /** Ours: no instance was made. */
    kind: z.literal('invalid'),
    /**
     * The `Err` of `ExecutionController::new`: the script's first compile error, or `PINE3001`
     * when it has nothing to run (a library).
     */
    diagnostic: Diagnostic,
  }),
]);
export type CreateResult = z.infer<typeof CreateResult>;

/** What one run produced (`ExecutionUpdate`). */
export const RunOutput = z.object({
  /** Ours: the instance ran. */
  kind: z.literal('output'),
  /** `ExecutionUpdate::output`, as changes against the last output the instance emitted. */
  delta: OutputDelta,
  /** `ExecutionUpdate::alerts`: the realtime alerts this run fired. */
  alerts: z.array(PineAlertEvent),
  /** `ExecutionUpdate::logs`; `null` for an instance created without `logs`. */
  logs: LogBatch.nullable(),
  /**
   * `ExecutionUpdate::error`: why the script stopped, still reported by runs that change nothing.
   * The output keeps the bars before the failure.
   */
  error: Diagnostic.nullable(),
  /** `ExecutionUpdate::rebuilt`: the whole history was replayed; alert routers do not notify. */
  rebuilt: z.boolean(),
});
export type RunOutput = z.infer<typeof RunOutput>;

/** What `instance_run` answers: the run's output, or the `request.*` data it needs first. */
export const InstanceRunResponse = z.discriminatedUnion('kind', [
  RunOutput,
  z.object({
    /** Ours: the script reads series the host has not provided; nothing ran. */
    kind: z.literal('needs_data'),
    /** Ours: every missing series; provide them all with `security_provide` and run again. */
    requests: z.array(SecurityRequest).min(1),
  }),
]);
export type InstanceRunResponse = z.infer<typeof InstanceRunResponse>;

// MARK: Operations

/** Why an operation could not be carried out. A script's own problems are never faults. */
export const ENGINE_FAULT_KINDS = [
  'bad_request',
  'bad_bars',
  'unknown_feed',
  'unknown_instance',
] as const;
export const EngineFaultKind = z.enum(ENGINE_FAULT_KINDS);
export type EngineFaultKind = z.infer<typeof EngineFaultKind>;

/** An operation's answer when it failed: the request did not fit this contract. */
export const EngineFault = z.object({
  /**
   * Ours: `bad_request` (the JSON does not match the operation's request), `bad_bars` (a block that
   * is not whole bars, or bars out of time order), `unknown_feed`, `unknown_instance`.
   */
  kind: EngineFaultKind,
  /** Ours: what was wrong, for logs; not shown to the user. */
  message: z.string(),
});
export type EngineFault = z.infer<typeof EngineFault>;

/** An empty answer: the operation was carried out. */
export const Done = z.object({}).strict();
export type Done = z.infer<typeof Done>;

/** How many bars a feed holds after the operation. */
export const FeedLength = z.object({
  /** Ours: the feed's bar count. */
  length: z.int().min(0),
});
export type FeedLength = z.infer<typeof FeedLength>;

const InstanceRef = z.object({
  /** Ours: the instance the operation is about. */
  instance: InstanceId,
});
const FeedRef = z.object({
  /** Ours: the feed the operation is about. */
  feed: FeedId,
});

/** `list_imports`: the libraries a source imports, so the host can fetch them before compiling. */
export const ListImportsRequest = z.object({
  /** `compiler::scan_imports(source)`: the script's or library's text. */
  source: PineSource,
});
export type ListImportsRequest = z.infer<typeof ListImportsRequest>;
export const ListImportsResponse = z.object({
  /** `CompiledProgram::imports[].path`, in source order: `user/Name/1`. */
  imports: z.array(LibraryPath),
});
export type ListImportsResponse = z.infer<typeof ListImportsResponse>;

/**
 * The library sources a compile may need, by import path: the script's imports and theirs
 * (what `LibraryResolver::source_for_library` would answer). A missing one is a compile error.
 */
export const LibrarySources = z.record(LibraryPath, PineSource);
export type LibrarySources = z.infer<typeof LibrarySources>;

/** `compile`. */
export const CompileRequest = z.object({
  /** `compiler::compile(source, …)`: the script's text. */
  source: PineSource,
  /** `compile(…, libraries)`: every library it imports, directly or through another library. */
  libraries: LibrarySources,
});
export type CompileRequest = z.infer<typeof CompileRequest>;

/** `input_activity`: which inputs the user can change while the inputs hold `values`. */
export const InputActivityRequest = CompileRequest.extend({
  /** `InputSchema::is_active(_, values)`: the values being edited; a missing one is the default. */
  values: InputValues,
});
export type InputActivityRequest = z.infer<typeof InputActivityRequest>;
export const InputActivityResponse = z.object({
  /** `InputSchema::is_active` of every input by id; an inactive one keeps its value. */
  active: z.record(z.string().min(1), z.boolean()),
});
export type InputActivityResponse = z.infer<typeof InputActivityResponse>;

/** `feed_create`, with the feed's bars as the bar block. */
export const FeedCreateRequest = FeedRef.extend({
  /** `ExecutionController::new(…, symbol, …)`: the market facts scripts on the feed read. */
  symbol: SymbolInfo,
  /**
   * `ExecutionController::with_bar_seconds`: the bar length scripts read, for a price-based chart
   * whose bars follow price; `null` reads it from the bars' times.
   */
  barSeconds: z.number().positive().nullable(),
});
export type FeedCreateRequest = z.infer<typeof FeedCreateRequest>;

/**
 * `feed_splice`: replace the feed's bars from index `from` on with the bar block: a live tick
 * (the last bar), a new bar (`from` is the length), a refreshed tail.
 */
export const FeedSpliceRequest = FeedRef.extend({
  /** Ours: the first bar replaced, at most the feed's length; a `from` past it is `bad_bars`. */
  from: z.int().min(0),
});
export type FeedSpliceRequest = z.infer<typeof FeedSpliceRequest>;

/**
 * `feed_prepend` (older history as the bar block, every bar before the feed's first) and
 * `feed_drop` (which drops the instances on the feed with it).
 */
export const FeedRequest = FeedRef;
export type FeedRequest = z.infer<typeof FeedRequest>;

/** `instance_create`. */
export const InstanceCreateRequest = InstanceSpec.extend({
  /** Ours: the new instance's name; one that exists is replaced. */
  instance: InstanceId,
  /** `ExecutionController::new(…, libraries, …)`: every library imported, at any depth. */
  libraries: LibrarySources,
});
export type InstanceCreateRequest = z.infer<typeof InstanceCreateRequest>;

/**
 * `instance_run`: bring the instance up to its feed (`ExecutionController::update`). The host
 * sends the visible range every time; one that differs from the last rebuilds the run.
 */
export const InstanceRunRequest = InstanceRef.extend({
  /** `update(_, _, now_ms)`: the wall clock, which decides whether the last bar has closed. */
  nowMs: EpochMs,
  /** `update(_, visible_range, _)`. */
  visibleRange: VisibleRange,
});
export type InstanceRunRequest = z.infer<typeof InstanceRunRequest>;

/** `security_provide`, with every series' bars in one bar block. */
export const SecurityProvideRequest = InstanceRef.extend({
  /** Ours: the requested series and where each sits in the block. */
  series: z.array(SecuritySeries).min(1),
});
export type SecurityProvideRequest = z.infer<typeof SecurityProvideRequest>;

/** `instance_style`: replace the instance's style choices; answered with a full output. */
export const InstanceStyleRequest = InstanceRef.extend({
  /** The new `PineInstance::style_overrides`, whole. */
  overrides: StyleOverrides,
});
export type InstanceStyleRequest = z.infer<typeof InstanceStyleRequest>;

/** `instance_style_rows`'s answer. */
export const StyleRowsResponse = z.object({
  /** `style_rows` of the instance's unstyled output, in output order. */
  rows: z.array(StyleRow),
});
export type StyleRowsResponse = z.infer<typeof StyleRowsResponse>;

/** `instance_snapshot`, `instance_style_rows` and `instance_drop`. */
export const InstanceRequest = InstanceRef;
export type InstanceRequest = z.infer<typeof InstanceRequest>;

type EngineOp = {
  /** The JSON request; `null` for an operation that takes none. */
  request: ZodType | null;
  /** Whether a bar block travels with the request. */
  bars: boolean;
  /** The JSON answer when the operation was carried out; otherwise it answers an `EngineFault`. */
  response: ZodType;
};

/** Every operation the engine exports, by name, with its request and answer. */
export const ENGINE_OPS = {
  version: { request: null, bars: false, response: EngineVersion },
  catalog: { request: null, bars: false, response: BuiltinCatalog },
  list_imports: { request: ListImportsRequest, bars: false, response: ListImportsResponse },
  compile: { request: CompileRequest, bars: false, response: CompileResult },
  input_activity: { request: InputActivityRequest, bars: false, response: InputActivityResponse },
  feed_create: { request: FeedCreateRequest, bars: true, response: FeedLength },
  feed_splice: { request: FeedSpliceRequest, bars: true, response: FeedLength },
  feed_prepend: { request: FeedRequest, bars: true, response: FeedLength },
  feed_drop: { request: FeedRequest, bars: false, response: Done },
  instance_create: { request: InstanceCreateRequest, bars: false, response: CreateResult },
  instance_run: { request: InstanceRunRequest, bars: false, response: InstanceRunResponse },
  security_provide: { request: SecurityProvideRequest, bars: true, response: Done },
  instance_snapshot: { request: InstanceRequest, bars: false, response: FullOutputDelta },
  instance_style: { request: InstanceStyleRequest, bars: false, response: FullOutputDelta },
  instance_style_rows: { request: InstanceRequest, bars: false, response: StyleRowsResponse },
  instance_drop: { request: InstanceRequest, bars: false, response: Done },
  stats: { request: null, bars: false, response: EngineStats },
} as const satisfies Readonly<Record<string, EngineOp>>;
export type EngineOpName = keyof typeof ENGINE_OPS;
