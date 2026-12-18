// The chart's settings: its style (the up and down colours, how prices read on its axis, and the
// drawn type's own settings: a candle's parts, a line's colour and width, a baseline's level, a
// Renko brick's size, a Line Break's lines) and its canvas (the background, the grid, the
// crosshair and the watermark). A change shows on the chart at once and is saved with the layout
// as it is made: there is no Save button. The changes of one opening are one undo step. The
// dialog floats beside the chart, which stays in view and in reach.

import { lineDefaultColor } from '@md/chart/series';
import { cssPacked } from '@md/chart/theme';
import { resolveCanvas } from '@md/core/chart/canvas';
import { SMALL_PRICES_EXAMPLE } from '@md/core/chart/format';
import { isSyntheticChartType, resolveChartStyle } from '@md/core/chart/kind';
import type { PackedColor } from '@md/protocol/base';
import {
  BACKGROUND_MODES,
  CANVAS_DEFAULTS,
  type CandleSettings,
  type CanvasLine,
  type CanvasSettings,
  CHART_STYLE_DEFAULTS,
  type ChartStyle,
  type ChartType,
  CONSTRUCTION_SOURCES,
  SIZE_METHODS,
  SMALL_PRICES,
} from '@md/protocol/layout';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { useResolvedTheme } from '../../app/media.ts';
import { chartPalette, defaultBorders, defaultWicks, seriesColors } from '../../app/theme.ts';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { Menu } from '../../ui/Menu.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { ColorWell } from '../drawing-ui/ColorWell.tsx';
import { Choice, Choices, ToolbarButton } from './controls.tsx';
import {
  patched,
  replaced,
  typedNumber,
  unlessDefault,
  withBrickRule,
  withTypeSettings,
} from './looks.ts';

/** The dialog's pages. */
const PAGES = ['symbol', 'scales', 'canvas'] as const;
type Page = (typeof PAGES)[number];

/** The most decimals the price precision offers (`ChartStyle.axisDecimals` takes up to 12). */
const MAX_DECIMALS = 12;
const AUTO = 'auto';
const DECIMAL_CHOICES = [AUTO, ...Array.from({ length: MAX_DECIMALS + 1 }, (_, n) => String(n))];

const WIDTHS = ['1', '2', '3', '4'] as const;

/** The candle types whose parts are switched on and off, and where their settings are. */
const CANDLE_PARTS: Partial<Record<ChartType, 'candles' | 'hollow' | 'heikinAshi'>> = {
  candles: 'candles',
  hollow_candles: 'hollow',
  heikin_ashi: 'heikinAshi',
};

/** What the chart's own colours default to in the theme the page shows. */
interface ThemeColors {
  readonly up: PackedColor;
  readonly down: PackedColor;
  readonly line: PackedColor;
  readonly surface: PackedColor;
  readonly grid: PackedColor;
  readonly crosshair: PackedColor;
}

function useThemeColors(): ThemeColors {
  const theme = useResolvedTheme();
  const palette = chartPalette(theme);
  const series = seriesColors(theme);
  return {
    up: series.up,
    down: series.down,
    line: series.line ?? lineDefaultColor(palette.surface),
    surface: cssPacked(palette.surface) ?? 0x000000ff,
    grid: cssPacked(palette.grid) ?? 0x808080ff,
    crosshair: cssPacked(palette.crosshair) ?? 0x808080ff,
  };
}

// MARK: Rows

/** A titled group of a page. */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 rounded-card border border-card-border bg-card px-3 py-2">
      <h3 className="pb-0.5 text-caption font-semibold text-text-secondary">{title}</h3>
      {children}
    </section>
  );
}

/** A setting's name and its control, on one row. */
function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 coarse:min-h-11">
      <span className="text-body">{label}</span>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

/** Back to the default, gray and underlined as a link is. */
function RestoreDefault({
  onReset,
  what,
}: {
  readonly onReset: () => void;
  readonly what: string;
}) {
  const m = useMessages();
  return (
    <button
      type="button"
      onClick={onReset}
      aria-label={m.chart.settings.restoreDefaultAria(what)}
      className="text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
    >
      {m.chart.settings.defaultButton}
    </button>
  );
}

/** A colour, with its default (the theme's or the chart's) until one is picked. */
function ColorRow({
  label,
  color,
  fallback,
  onChange,
}: {
  readonly label: string;
  readonly color: PackedColor | null | undefined;
  readonly fallback: PackedColor;
  readonly onChange: (color: PackedColor | undefined) => void;
}) {
  const set = color !== null && color !== undefined;
  return (
    <Row label={label}>
      {set ? <RestoreDefault what={label} onReset={() => onChange(undefined)} /> : null}
      <ColorWell label={label} color={set ? color : fallback} onChange={onChange} />
    </Row>
  );
}

/**
 * A number typed in: saved as it is typed while it is one the setting takes, and said what is
 * wrong while it is not. A change from elsewhere (an undo) shows in it.
 */
function NumberRow({
  label,
  value,
  limits,
  hint,
  problem,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly limits: { readonly min: number; readonly max: number; readonly whole?: boolean };
  readonly hint?: string;
  /** What is wrong with a text the setting does not take. */
  readonly problem: string;
  readonly onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((held) => (typedNumber(held, limits) === value ? held : String(value)));
  }, [value, limits]);
  const typed = typedNumber(text, limits);
  return (
    <TextField
      label={label}
      type="text"
      inputMode={limits.whole === true ? 'numeric' : 'decimal'}
      value={text}
      error={typed === null ? problem : null}
      {...(hint === undefined ? {} : { hint })}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        const parsed = typedNumber(next, limits);
        if (parsed !== null && parsed !== value) onChange(parsed);
      }}
    />
  );
}

const ATR_LIMITS = { min: 1, max: 500, whole: true } as const;
const AMOUNT_LIMITS = { min: Number.MIN_VALUE, max: 1_000_000_000 } as const;
const PERCENT_LIMITS = { min: 0.0001, max: 100 } as const;
const LINES_LIMITS = { min: 1, max: 20, whole: true } as const;
const LEVEL_LIMITS = { min: 0, max: 100 } as const;

// MARK: Pages

interface PageProps {
  readonly type: ChartType;
  readonly style: ChartStyle;
  readonly canvas: CanvasSettings;
  readonly theme: ThemeColors;
  readonly onStyle: (style: ChartStyle) => void;
  readonly onCanvas: (canvas: CanvasSettings) => void;
}

/**
 * A candle's body, its borders and their colours, its wick and the wick's colours: `onChange` hands
 * over its new settings. The border colours show while borders are on, and always on hollow
 * candles (`outlined`), whose outline stays with borders off.
 */
function CandleParts({
  style,
  settings,
  outlined = false,
  onChange,
}: {
  readonly style: ChartStyle;
  readonly settings: CandleSettings | undefined;
  readonly outlined?: boolean;
  readonly onChange: (settings: CandleSettings) => void;
}) {
  const m = useMessages();
  const s = m.chart.settings;
  const theme = useResolvedTheme();
  const defaults = CHART_STYLE_DEFAULTS.candles;
  const borderShown = outlined || (settings?.border ?? defaults.border);
  const borders = defaultBorders(style, settings, theme);
  const wickOn = settings?.wick ?? defaults.wick;
  const wicks = defaultWicks(style, settings, theme);
  const part = (name: 'body' | 'border' | 'wick', label: string) => (
    <Switch
      label={label}
      checked={settings?.[name] ?? defaults[name]}
      onChange={(on) => onChange(patched(settings, { [name]: unlessDefault(on, defaults[name]) }))}
    />
  );
  return (
    <>
      {part('body', s.body)}
      {part('border', s.borders)}
      {borderShown ? (
        <>
          <ColorRow
            label={s.upBorderColor}
            color={settings?.upBorder}
            fallback={borders.up}
            onChange={(upBorder) => onChange(patched(settings, { upBorder }))}
          />
          <ColorRow
            label={s.downBorderColor}
            color={settings?.downBorder}
            fallback={borders.down}
            onChange={(downBorder) => onChange(patched(settings, { downBorder }))}
          />
        </>
      ) : null}
      {part('wick', s.wick)}
      {wickOn ? (
        <>
          <ColorRow
            label={s.upWickColor}
            color={settings?.upWick}
            fallback={wicks.up}
            onChange={(upWick) => onChange(patched(settings, { upWick }))}
          />
          <ColorRow
            label={s.downWickColor}
            color={settings?.downWick}
            fallback={wicks.down}
            onChange={(downWick) => onChange(patched(settings, { downWick }))}
          />
        </>
      ) : null}
    </>
  );
}

function SymbolPage({ type, style, theme, onStyle }: PageProps) {
  const m = useMessages();
  const s = m.chart.settings;
  const resolved = resolveChartStyle(style);
  const upDown = type !== 'line' && type !== 'area';
  const colors = upDown ? (
    <Section title={s.colors}>
      <ColorRow
        label={s.upColor}
        color={style.bullish}
        fallback={theme.up}
        onChange={(color) => onStyle(patched(style, { bullish: color }))}
      />
      <ColorRow
        label={s.downColor}
        color={style.bearish}
        fallback={theme.down}
        onChange={(color) => onStyle(patched(style, { bearish: color }))}
      />
    </Section>
  ) : null;

  const candleKey = CANDLE_PARTS[type];
  if (candleKey !== undefined) {
    return (
      <>
        {colors}
        <Section title={m.chartTypes[type]}>
          <CandleParts
            style={style}
            settings={style[candleKey]}
            outlined={candleKey === 'hollow'}
            onChange={(settings) => onStyle(replaced(style, candleKey, settings))}
          />
          <Switch
            label={s.colorByPreviousClose}
            checked={resolved[candleKey].colorByPreviousClose}
            onChange={(on) =>
              onStyle(
                withTypeSettings(style, candleKey, {
                  colorByPreviousClose: unlessDefault(
                    on,
                    CHART_STYLE_DEFAULTS[candleKey].colorByPreviousClose,
                  ),
                }),
              )
            }
          />
        </Section>
      </>
    );
  }

  switch (type) {
    case 'bars':
      return (
        <>
          {colors}
          <Section title={m.chartTypes.bars}>
            <Switch
              label={s.thinBars}
              checked={resolved.bars.thin}
              onChange={(on) =>
                onStyle(
                  withTypeSettings(style, 'bars', {
                    thin: unlessDefault(on, CHART_STYLE_DEFAULTS.bars.thin),
                  }),
                )
              }
            />
            <Switch
              label={s.openCloseTicks}
              checked={resolved.bars.ticks}
              onChange={(on) =>
                onStyle(
                  withTypeSettings(style, 'bars', {
                    ticks: unlessDefault(on, CHART_STYLE_DEFAULTS.bars.ticks),
                  }),
                )
              }
            />
          </Section>
        </>
      );
    case 'line':
    case 'area': {
      const lineKey = type === 'line' ? 'line' : 'area';
      const color = type === 'line' ? style.line?.color : style.area?.line;
      const width = type === 'line' ? resolved.line.width : resolved.area.width;
      return (
        <Section title={m.chartTypes[type]}>
          <ColorRow
            label={s.lineColor}
            color={color}
            fallback={theme.line}
            onChange={(next) =>
              onStyle(
                type === 'line'
                  ? withTypeSettings(style, 'line', { color: next })
                  : withTypeSettings(style, 'area', { line: next }),
              )
            }
          />
          <Row label={s.lineWidth}>
            <Segmented
              label={s.lineWidth}
              value={String(width) as (typeof WIDTHS)[number]}
              options={WIDTHS.map((each) => ({ value: each, label: each }))}
              onChange={(next) =>
                onStyle(
                  withTypeSettings(style, lineKey, {
                    width: unlessDefault(Number(next), CHART_STYLE_DEFAULTS[lineKey].width),
                  }),
                )
              }
            />
          </Row>
        </Section>
      );
    }
    case 'baseline':
      return (
        <>
          {colors}
          <Section title={m.chartTypes.baseline}>
            <NumberRow
              label={s.levelPercentLabel}
              value={resolved.baseline.levelPercent}
              limits={LEVEL_LIMITS}
              problem={s.levelPercentProblem}
              onChange={(level) =>
                onStyle(
                  withTypeSettings(style, 'baseline', {
                    levelPercent: unlessDefault(level, CHART_STYLE_DEFAULTS.baseline.levelPercent),
                  }),
                )
              }
            />
          </Section>
        </>
      );
    case 'columns':
      return (
        <>
          {colors}
          <Section title={m.chartTypes.columns}>
            <Switch
              label={s.colorByPreviousClose}
              checked={resolved.columns.colorByPreviousClose}
              onChange={(on) =>
                onStyle(
                  withTypeSettings(style, 'columns', {
                    colorByPreviousClose: unlessDefault(
                      on,
                      CHART_STYLE_DEFAULTS.columns.colorByPreviousClose,
                    ),
                  }),
                )
              }
            />
          </Section>
        </>
      );
    case 'renko': {
      const rule = resolved.renko.size;
      return (
        <>
          {colors}
          <Section title={s.boxSize}>
            <Row label={s.method}>
              <Segmented
                label={s.boxSizeMethodLabel}
                value={rule.method}
                options={SIZE_METHODS.map((method) => ({
                  value: method,
                  label: s.sizeMethods[method],
                }))}
                onChange={(method) => onStyle(withBrickRule(style, { method }))}
              />
            </Row>
            {rule.method === 'atr' ? (
              <NumberRow
                label={s.atrLength}
                value={rule.atrLength}
                limits={ATR_LIMITS}
                problem={s.atrLengthProblem}
                hint={s.atrLengthHint}
                onChange={(atrLength) => onStyle(withBrickRule(style, { atrLength }))}
              />
            ) : null}
            {rule.method === 'traditional' ? (
              <NumberRow
                label={s.boxSizePriceLabel}
                value={rule.amount}
                limits={AMOUNT_LIMITS}
                problem={s.boxSizePriceProblem}
                onChange={(amount) => onStyle(withBrickRule(style, { amount }))}
              />
            ) : null}
            {rule.method === 'percent' ? (
              <NumberRow
                label={s.boxSizePercentLabel}
                value={rule.percent}
                limits={PERCENT_LIMITS}
                problem={s.boxSizePercentProblem}
                onChange={(percent) => onStyle(withBrickRule(style, { percent }))}
              />
            ) : null}
          </Section>
          <Section title={s.bricks}>
            <Row label={s.source}>
              <Segmented
                label={s.brickSourceLabel}
                value={resolved.renko.source}
                options={CONSTRUCTION_SOURCES.map((source) => ({
                  value: source,
                  label: s.constructionSources[source],
                }))}
                onChange={(source) =>
                  onStyle(
                    withTypeSettings(style, 'renko', {
                      source: unlessDefault(source, CHART_STYLE_DEFAULTS.renko.source),
                    }),
                  )
                }
              />
            </Row>
            <Switch
              label={s.wicks}
              checked={resolved.renko.wicks}
              onChange={(on) =>
                onStyle(
                  withTypeSettings(style, 'renko', {
                    wicks: unlessDefault(on, CHART_STYLE_DEFAULTS.renko.wicks),
                  }),
                )
              }
            />
            <CandleParts
              style={style}
              settings={style.renko?.candle}
              onChange={(candle) => onStyle(withTypeSettings(style, 'renko', { candle }))}
            />
          </Section>
        </>
      );
    }
    case 'line_break':
      return (
        <>
          {colors}
          <Section title={m.chartTypes.line_break}>
            <NumberRow
              label={s.linesBreakLabel}
              value={resolved.lineBreak.lines}
              limits={LINES_LIMITS}
              problem={s.linesBreakProblem}
              onChange={(lines) =>
                onStyle(
                  withTypeSettings(style, 'lineBreak', {
                    lines: unlessDefault(lines, CHART_STYLE_DEFAULTS.lineBreak.lines),
                  }),
                )
              }
            />
            <CandleParts
              style={style}
              settings={style.lineBreak?.candle}
              onChange={(candle) => onStyle(withTypeSettings(style, 'lineBreak', { candle }))}
            />
          </Section>
        </>
      );
    default:
      // Every other type is not drawn yet: its own settings wait for it.
      return colors;
  }
}

function ScalesPage({ style, onStyle }: PageProps) {
  const m = useMessages();
  const s = m.chart.settings;
  const decimals = style.axisDecimals;
  const label = decimals === undefined ? s.precisionAuto : s.precisionDecimals(decimals);
  return (
    <Section title={s.priceScale}>
      <Row label={s.precision}>
        <Menu
          align="end"
          trigger={
            <ToolbarButton aria-label={s.precisionAria(label)} title={s.precision}>
              <span>{label}</span>
              <ChevronDown size={14} aria-hidden className="text-text-secondary" />
            </ToolbarButton>
          }
        >
          <Choices
            value={decimals === undefined ? AUTO : String(decimals)}
            options={DECIMAL_CHOICES}
            onChange={(next) =>
              onStyle(patched(style, { axisDecimals: next === AUTO ? undefined : Number(next) }))
            }
          >
            {DECIMAL_CHOICES.map((each) => (
              <Choice
                key={each}
                value={each}
                label={each === AUTO ? s.precisionAuto : s.precisionDecimals(Number(each))}
              />
            ))}
          </Choices>
        </Menu>
      </Row>
      <Row label={s.smallPrices}>
        <Segmented
          label={s.smallPrices}
          value={resolveChartStyle(style).axisSmallPrices}
          options={SMALL_PRICES.map((each) => ({ value: each, label: SMALL_PRICES_EXAMPLE[each] }))}
          onChange={(next) =>
            onStyle(
              patched(style, {
                axisSmallPrices: unlessDefault(next, CHART_STYLE_DEFAULTS.axisSmallPrices),
              }),
            )
          }
        />
      </Row>
    </Section>
  );
}

/** One kind of canvas line: shown or not, and its colour. */
function LineRows({
  label,
  line,
  fallback,
  onChange,
}: {
  readonly label: string;
  readonly line: CanvasLine | undefined;
  readonly fallback: PackedColor;
  readonly onChange: (line: CanvasLine) => void;
}) {
  const m = useMessages();
  return (
    <>
      <Switch
        label={label}
        checked={line?.visible ?? true}
        onChange={(on) => onChange(patched(line, { visible: unlessDefault(on, true) }))}
      />
      <ColorRow
        label={m.chart.settings.lineColorLabel(label)}
        color={line?.color}
        fallback={fallback}
        onChange={(color) => onChange(patched(line, { color }))}
      />
    </>
  );
}

function CanvasPage({ canvas, theme, onCanvas }: PageProps) {
  const m = useMessages();
  const s = m.chart.settings;
  const resolved = resolveCanvas(canvas);
  const background = canvas.background;
  return (
    <>
      <Section title={s.background}>
        <Row label={s.fill}>
          <Segmented
            label={s.backgroundFillLabel}
            value={resolved.background.mode}
            options={BACKGROUND_MODES.map((mode) => ({
              value: mode,
              label: s.backgroundModes[mode],
            }))}
            onChange={(mode) =>
              onCanvas(
                patched(canvas, {
                  background: patched(background, {
                    mode: unlessDefault(mode, CANVAS_DEFAULTS.background.mode),
                  }),
                }),
              )
            }
          />
        </Row>
        {resolved.background.mode === 'solid' ? (
          <ColorRow
            label={s.color}
            color={background?.solid}
            fallback={theme.surface}
            onChange={(solid) =>
              onCanvas(patched(canvas, { background: patched(background, { solid }) }))
            }
          />
        ) : (
          <>
            <ColorRow
              label={s.topColor}
              color={background?.top}
              fallback={theme.surface}
              onChange={(top) =>
                onCanvas(patched(canvas, { background: patched(background, { top }) }))
              }
            />
            <ColorRow
              label={s.bottomColor}
              color={background?.bottom}
              fallback={theme.surface}
              onChange={(bottom) =>
                onCanvas(patched(canvas, { background: patched(background, { bottom }) }))
              }
            />
          </>
        )}
      </Section>
      <Section title={s.grid}>
        <LineRows
          label={s.verticalLines}
          line={canvas.verticalGrid}
          fallback={theme.grid}
          onChange={(verticalGrid) => onCanvas(patched(canvas, { verticalGrid }))}
        />
        <LineRows
          label={s.horizontalLines}
          line={canvas.horizontalGrid}
          fallback={theme.grid}
          onChange={(horizontalGrid) => onCanvas(patched(canvas, { horizontalGrid }))}
        />
      </Section>
      <Section title={s.crosshair}>
        <LineRows
          label={s.crosshair}
          line={canvas.crosshair}
          fallback={theme.crosshair}
          onChange={(crosshair) => onCanvas(patched(canvas, { crosshair }))}
        />
      </Section>
      <Section title={s.watermark}>
        <Switch
          label={s.watermarkShowLabel}
          checked={resolved.watermark.mode === 'symbol'}
          onChange={(on) =>
            onCanvas(
              patched(canvas, {
                watermark: patched(canvas.watermark, { mode: on ? 'symbol' : undefined }),
              }),
            )
          }
        />
      </Section>
    </>
  );
}

const PAGE_VIEWS = {
  symbol: SymbolPage,
  scales: ScalesPage,
  canvas: CanvasPage,
} as const satisfies Record<Page, (props: PageProps) => ReactNode>;

// MARK: The dialog

export interface ChartSettingsProps {
  /** The type the chart draws. */
  readonly type: ChartType;
  readonly style: ChartStyle | undefined;
  readonly canvas: CanvasSettings | undefined;
  /** A change of the style; `burst` names this opening of the dialog (one undo step). */
  readonly onStyle: (style: ChartStyle, burst: string) => void;
  readonly onCanvas: (canvas: CanvasSettings, burst: string) => void;
}

const NO_STYLE: ChartStyle = {};
const NO_CANVAS: CanvasSettings = {};

/** The toolbar's chart settings button and the dialog it opens. */
export function ChartSettingsButton({
  type,
  style,
  canvas,
  onStyle,
  onCanvas,
}: ChartSettingsProps) {
  const m = useMessages();
  const s = m.chart.settings;
  const id = useId();
  const [opens, setOpens] = useState(0);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>('symbol');
  const theme = useThemeColors();
  const burst = `${id}-${opens}`;
  const props: PageProps = {
    type,
    style: style ?? NO_STYLE,
    canvas: canvas ?? NO_CANVAS,
    theme,
    onStyle: (next) => onStyle(next, burst),
    onCanvas: (next) => onCanvas(next, burst),
  };
  const View = PAGE_VIEWS[page];
  const customised = style !== undefined || canvas !== undefined;
  const typeName = isSyntheticChartType(type)
    ? s.syntheticChartName(m.chartTypes[type])
    : s.genericChartName;
  return (
    <>
      <ToolbarButton
        aria-label={s.buttonLabel}
        title={s.buttonLabel}
        aria-expanded={open}
        onClick={() => {
          if (!open) setOpens((count) => count + 1);
          setOpen(!open);
        }}
      >
        <SlidersHorizontal size={16} aria-hidden />
      </ToolbarButton>
      <Dialog.Root open={open} modal={false} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Content
            aria-describedby={undefined}
            // The chart stays in reach: a press on it leaves the dialog open.
            onInteractOutside={(event) => event.preventDefault()}
            className="fixed top-2 end-2 z-50 flex max-h-[calc(100dvh-16px)] w-[min(400px,calc(100vw-16px))] flex-col rounded-card bg-surface shadow-float sm:top-16 sm:end-4 sm:max-h-[calc(100dvh-80px)]"
          >
            <div className="flex items-start gap-3 px-4 pt-4 pb-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <Dialog.Title className="text-body font-semibold">
                  {s.dialogTitle(typeName)}
                </Dialog.Title>
                <p className="text-caption text-text-secondary">{s.autosaveHint}</p>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={m.common.close}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
                >
                  <X size={16} aria-hidden />
                </button>
              </Dialog.Close>
            </div>
            <div
              role="tablist"
              aria-label={s.pagesLabel}
              className="flex flex-wrap gap-1 border-b border-separator px-3 pb-2"
            >
              {PAGES.map((each) => (
                <button
                  key={each}
                  type="button"
                  role="tab"
                  aria-selected={each === page}
                  onClick={() => setPage(each)}
                  className={cx(
                    'h-7 rounded-md px-2.5 text-text-secondary hover:bg-hover hover:text-text coarse:h-11',
                    each === page && 'bg-selected text-text',
                  )}
                >
                  {s.pages[each]}
                </button>
              ))}
            </div>
            <div
              role="tabpanel"
              aria-label={s.pages[page]}
              className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4"
            >
              <View {...props} />
            </div>
            {customised ? (
              <div className="flex justify-start border-t border-separator px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    onStyle(NO_STYLE, burst);
                    onCanvas(NO_CANVAS, burst);
                  }}
                  className="text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
                >
                  {s.restoreAllDefaults}
                </button>
              </div>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
