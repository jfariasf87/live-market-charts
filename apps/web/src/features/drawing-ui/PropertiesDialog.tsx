// Ported from DegenView src/ui/drawing/properties/{mod,style,levels,text,coordinates,visibility,
// forecast_pages,fib_pages}.rs (GPL-3.0-only).
// The properties dialog of one drawing: Style, Inputs, Levels, Text, Coordinates and Visibility,
// each only where the tool has something for it. It edits a working copy that the chart shows in
// place of the drawing; OK keeps it as one change (one undo step) and Cancel or Escape throws it
// away. Return applies it unless a field has the keyboard. It floats beside the chart, so the
// chart stays in view and in reach.
import { anchorReads } from '@md/core/drawing/model';
import {
  CAPS,
  capsHas,
  PITCHFORK_VARIANTS,
  pitchforkVariantOfTool,
  type ResolvedDrawingStyle,
  resolveDrawingStyle,
  toolCaps,
} from '@md/core/drawing/style';
import { showsRow } from '@md/core/drawing/visibility';
import {
  type Drawing,
  HORIZONTAL_ALIGNS,
  type HorizontalAlign,
  LINE_ENDS,
  type LineEnd,
  STATS_POSITIONS,
  STROKE_WIDTH_LIMITS,
  type StatsPosition,
  TEXT_ORIENTATIONS,
  TEXT_SIZE_LIMITS,
  type TextOrientation,
  VERTICAL_ALIGNS,
  type VerticalAlign,
  VISIBILITY_ROWS,
} from '@md/protocol/drawing';
import { LINE_DASHES, type LineDash } from '@md/protocol/layout';
import { Dialog, Switch as RadixSwitch } from 'radix-ui';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { Segmented } from '../../ui/Segmented.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { ColorWell } from './ColorWell.tsx';
import { useDrawingUi } from './context.tsx';
import { ToolGlyph } from './glyphs.tsx';
import {
  anchorLabel,
  committed,
  MAX_LISTED,
  type PropertyTab,
  parseUtcMinute,
  propertiesOf,
  propertyTabs,
  utcMinuteText,
  withEditedStyle,
  withEditedText,
  withMovedAnchor,
  withPitchforkVariant,
  withVisibility,
} from './properties.ts';
import { typing } from './shortcuts.ts';
import { drawingToolLabel, isDrawnTool } from './tools.ts';

type Edit = (style: ResolvedDrawingStyle) => void;

interface PageProps {
  readonly draft: Drawing;
  readonly style: ResolvedDrawingStyle;
  readonly restyle: (edit: Edit) => void;
  readonly change: (draft: Drawing) => void;
}

/** A titled group of a page (`Page::section`). */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 rounded-card border border-card-border bg-card px-3 py-2">
      <h3 className="pb-0.5 text-caption font-semibold text-text-secondary">{title}</h3>
      {children}
    </section>
  );
}

/** A row: a label, and its control on the right. */
function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 coarse:min-h-11">
      <span>{label}</span>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * A number typed in a field: kept as typed while it is being typed, and handed over each time it
 * reads as a number. The style it lands in is kept in range, so an absurd value is never stored.
 */
function NumberField({
  label,
  value,
  step = 1,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : String(value);
  return (
    <input
      id={id}
      type="number"
      aria-label={label}
      step={step}
      value={shown}
      onFocus={() => {
        setText(String(value));
        setEditing(true);
      }}
      onBlur={() => setEditing(false)}
      onChange={(event) => {
        setText(event.target.value);
        const number = Number.parseFloat(event.target.value);
        if (Number.isFinite(number)) onChange(number);
      }}
      className="h-7 w-[130px] rounded-md border border-card-border bg-surface px-2 text-end text-text outline-none focus:border-selected-stroke coarse:h-11"
    />
  );
}

/** A switch beside another control of its row, named for screen readers only. */
function Toggle({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <RadixSwitch.Root
      aria-label={label}
      checked={checked}
      onCheckedChange={onChange}
      className="relative h-5 w-8 shrink-0 rounded-full bg-well transition-colors data-[state=checked]:bg-text coarse:before:absolute coarse:before:-inset-3 coarse:before:content-['']"
    >
      <RadixSwitch.Thumb className="absolute start-0.5 top-0.5 size-4 rounded-full bg-surface shadow-[0_0_0_1px_var(--md-card-border)] transition-[inset-inline-start] data-[state=checked]:start-3.5" />
    </RadixSwitch.Root>
  );
}

function Choice<Value extends string>({
  label,
  value,
  options,
  text,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly Value[];
  readonly text: (value: Value) => string;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <Row label={label}>
      <Segmented
        label={label}
        value={value}
        options={options.map((option) => ({ value: option, label: text(option) }))}
        onChange={onChange}
      />
    </Row>
  );
}

function StylePage({ draft, style, restyle, change }: PageProps) {
  const m = useMessages();
  const p = m.drawing.properties;
  const caps = toolCaps(draft.tool);
  const has = (cap: bigint) => capsHas(caps, cap);
  const variant = pitchforkVariantOfTool(draft.tool);
  return (
    <>
      {variant === undefined ? null : (
        <Section title={p.construction}>
          <Choice
            label={p.pitchfork}
            value={variant}
            options={PITCHFORK_VARIANTS}
            text={(v) => m.drawing.pitchforkVariants[v]}
            onChange={(next) => change(withPitchforkVariant(draft, next))}
          />
        </Section>
      )}
      {has(CAPS.COLOR) || has(CAPS.WIDTH) || has(CAPS.DASH) ? (
        <Section title={p.line}>
          {has(CAPS.COLOR) ? (
            <Row label={p.color}>
              <ColorWell
                label={m.drawing.toolbar.lineColor}
                color={style.stroke.color}
                onChange={(color) =>
                  restyle((next) => {
                    next.stroke.color = color;
                  })
                }
              />
            </Row>
          ) : null}
          {has(CAPS.WIDTH) ? (
            <Row label={p.width}>
              <NumberField
                label={m.drawing.toolbar.lineWidth}
                value={style.stroke.width}
                step={0.5}
                onChange={(width) =>
                  restyle((next) => {
                    next.stroke.width = Math.min(
                      Math.max(width, STROKE_WIDTH_LIMITS.min),
                      STROKE_WIDTH_LIMITS.max,
                    );
                  })
                }
              />
            </Row>
          ) : null}
          {has(CAPS.DASH) ? (
            <Choice<LineDash>
              label={p.style}
              value={style.stroke.dash}
              options={LINE_DASHES}
              text={(dash) => m.drawing.lineDash[dash]}
              onChange={(dash) =>
                restyle((next) => {
                  next.stroke.dash = dash;
                })
              }
            />
          ) : null}
        </Section>
      ) : null}
      {has(CAPS.FILL) || has(CAPS.BOX) || has(CAPS.MIDDLE_LINE) ? (
        <Section title={p.shape}>
          {has(CAPS.FILL) ? (
            <Row label={p.background}>
              <ColorWell
                label={m.drawing.toolbar.fillColor}
                color={style.fill.color}
                onChange={(color) =>
                  restyle((next) => {
                    next.fill.color = color;
                    next.fill.enabled = true;
                  })
                }
              />
              <Toggle
                label={p.backgroundShown}
                checked={style.fill.enabled}
                onChange={(enabled) =>
                  restyle((next) => {
                    next.fill.enabled = enabled;
                  })
                }
              />
            </Row>
          ) : null}
          {has(CAPS.BOX) ? (
            <Row label={p.border}>
              <ColorWell
                label={m.drawing.toolbar.borderColor}
                color={style.border.color}
                onChange={(color) =>
                  restyle((next) => {
                    next.border.color = color;
                    next.border.enabled = true;
                  })
                }
              />
              <Toggle
                label={p.borderShown}
                checked={style.border.enabled}
                onChange={(enabled) =>
                  restyle((next) => {
                    next.border.enabled = enabled;
                  })
                }
              />
            </Row>
          ) : null}
          {has(CAPS.MIDDLE_LINE) ? (
            <Switch
              label={p.middleLine}
              checked={style.middleLine.enabled}
              onChange={(enabled) =>
                restyle((next) => {
                  next.middleLine.enabled = enabled;
                })
              }
            />
          ) : null}
        </Section>
      ) : null}
      {has(CAPS.EXTEND) ? (
        <Section title={p.extend}>
          <Switch
            label={p.extendLeft}
            checked={style.extendLeft}
            onChange={(on) =>
              restyle((next) => {
                next.extendLeft = on;
              })
            }
          />
          <Switch
            label={p.extendRight}
            checked={style.extendRight}
            onChange={(on) =>
              restyle((next) => {
                next.extendRight = on;
              })
            }
          />
        </Section>
      ) : null}
      {has(CAPS.ENDS) ? (
        <Section title={p.arrowheads}>
          <Choice<LineEnd>
            label={p.start}
            value={style.headStart}
            options={LINE_ENDS}
            text={(end) => m.drawing.lineEnds[end]}
            onChange={(end) =>
              restyle((next) => {
                next.headStart = end;
              })
            }
          />
          <Choice<LineEnd>
            label={p.end}
            value={style.headEnd}
            options={LINE_ENDS}
            text={(end) => m.drawing.lineEnds[end]}
            onChange={(end) =>
              restyle((next) => {
                next.headEnd = end;
              })
            }
          />
        </Section>
      ) : null}
      {has(CAPS.MIDDLE_POINT) ||
      has(CAPS.PRICE_LABELS) ||
      has(CAPS.TIME_LABEL) ||
      variant !== undefined ? (
        <Section title={p.details}>
          {has(CAPS.MIDDLE_POINT) ? (
            <Switch
              label={p.middlePoint}
              checked={style.middlePoint}
              onChange={(on) =>
                restyle((next) => {
                  next.middlePoint = on;
                })
              }
            />
          ) : null}
          {has(CAPS.PRICE_LABELS) ? (
            <Switch
              label={p.priceLabels}
              checked={style.priceLabels}
              onChange={(on) =>
                restyle((next) => {
                  next.priceLabels = on;
                })
              }
            />
          ) : null}
          {has(CAPS.TIME_LABEL) ? (
            <Switch
              label={p.timeLabel}
              checked={style.timeLabel}
              onChange={(on) =>
                restyle((next) => {
                  next.timeLabel = on;
                })
              }
            />
          ) : null}
          {variant === undefined ? null : (
            <Switch
              label={p.useOneColor}
              checked={style.useOneColor}
              onChange={(on) =>
                restyle((next) => {
                  next.useOneColor = on;
                })
              }
            />
          )}
        </Section>
      ) : null}
      {has(CAPS.STATS) ? (
        <Section title={p.statistics}>
          {(
            [
              ['priceRange', p.priceRange],
              ['percent', p.percentChange],
              ['bars', p.bars],
              ['time', p.time],
              ['distance', p.distance],
              ['angle', p.angle],
              ['alwaysShow', p.alwaysShow],
            ] as const
          ).map(([key, label]) => (
            <Switch
              key={key}
              label={label}
              checked={style.stats[key]}
              onChange={(on) =>
                restyle((next) => {
                  next.stats[key] = on;
                })
              }
            />
          ))}
          <Choice<StatsPosition>
            label={p.position}
            value={style.stats.position}
            options={STATS_POSITIONS}
            text={(pos) => m.drawing.statsPositions[pos]}
            onChange={(position) =>
              restyle((next) => {
                next.stats.position = position;
              })
            }
          />
        </Section>
      ) : null}
    </>
  );
}

function LevelsPage({ draft, style, restyle }: PageProps) {
  const m = useMessages();
  const p = m.drawing.properties;
  const fib = draft.tool === 'fib_retracement' || draft.tool === 'fib_extension';
  if (fib) {
    return (
      <>
        <Section title={p.levels}>
          {style.fib.levels.map((level, index) => (
            <div key={index} className="flex min-h-7 items-center gap-2 coarse:min-h-11">
              {/* On a touch screen the box is the middle of a 44 px target. */}
              <label className="flex shrink-0 items-center justify-center coarse:size-11">
                <input
                  type="checkbox"
                  aria-label={p.levelShown(index + 1)}
                  checked={level.enabled}
                  onChange={(event) =>
                    restyle((next) => {
                      const held = next.fib.levels[index];
                      if (held !== undefined) held.enabled = event.target.checked;
                    })
                  }
                  className="size-4 accent-current"
                />
              </label>
              <NumberField
                label={p.level(index + 1)}
                value={level.ratio}
                step={0.001}
                onChange={(ratio) =>
                  restyle((next) => {
                    const held = next.fib.levels[index];
                    if (held !== undefined) held.ratio = ratio;
                  })
                }
              />
              <ColorWell
                label={p.levelColor(index + 1)}
                color={level.color}
                onChange={(color) =>
                  restyle((next) => {
                    const held = next.fib.levels[index];
                    if (held !== undefined) held.color = color;
                  })
                }
              />
            </div>
          ))}
        </Section>
        <Section title={p.labels}>
          {(
            [
              ['reverse', p.reverse],
              ['showLabels', p.levels],
              ['showPrices', p.prices],
              ['asPercent', p.levelsAsPercent],
              ['trendLine', p.trendLine],
              ['logLevels', p.logLevels],
            ] as const
          ).map(([key, label]) => (
            <Switch
              key={key}
              label={label}
              checked={style.fib[key]}
              onChange={(on) =>
                restyle((next) => {
                  next.fib[key] = on;
                })
              }
            />
          ))}
          <Choice<HorizontalAlign>
            label={p.horizontal}
            value={style.fib.labelH}
            options={HORIZONTAL_ALIGNS}
            text={(align) => m.drawing.horizontalAligns[align]}
            onChange={(align) =>
              restyle((next) => {
                next.fib.labelH = align;
              })
            }
          />
          <Choice<VerticalAlign>
            label={p.vertical}
            value={style.fib.labelV}
            options={VERTICAL_ALIGNS}
            text={(align) => m.drawing.verticalAligns[align]}
            onChange={(align) =>
              restyle((next) => {
                next.fib.labelV = align;
              })
            }
          />
        </Section>
      </>
    );
  }
  const fork = pitchforkVariantOfTool(draft.tool) !== undefined;
  const levels = fork ? style.pitchforkLevels : style.channelLevels;
  const key = fork ? 'pitchforkLevels' : 'channelLevels';
  return (
    <Section title={p.levels}>
      {levels.map((level, index) => (
        <div key={index} className="flex min-h-7 items-center gap-2 coarse:min-h-11">
          {/* On a touch screen the box is the middle of a 44 px target. */}
          <label className="flex shrink-0 items-center justify-center coarse:size-11">
            <input
              type="checkbox"
              aria-label={p.levelShown(index + 1)}
              checked={level.line.enabled}
              onChange={(event) =>
                restyle((next) => {
                  const held = next[key][index];
                  if (held !== undefined) held.line.enabled = event.target.checked;
                })
              }
              className="size-4 accent-current"
            />
          </label>
          <NumberField
            label={p.level(index + 1)}
            value={level.ratio}
            step={0.001}
            onChange={(ratio) =>
              restyle((next) => {
                const held = next[key][index];
                if (held !== undefined) held.ratio = ratio;
              })
            }
          />
          <ColorWell
            label={p.levelColor(index + 1)}
            color={level.line.color}
            onChange={(color) =>
              restyle((next) => {
                const held = next[key][index];
                if (held !== undefined) held.line.color = color;
              })
            }
          />
        </div>
      ))}
    </Section>
  );
}

function InputsPage({ draft, style, restyle }: PageProps) {
  const m = useMessages();
  const p = m.drawing.properties;
  const caps = toolCaps(draft.tool);
  if (capsHas(caps, CAPS.MEASURE)) {
    return (
      <Section title={p.show}>
        {(
          [
            ['price', p.priceRange],
            ['percent', p.percentChange],
            ['ticks', p.ticks],
            ['bars', p.bars],
            ['time', p.time],
            ['volume', p.volume],
          ] as const
        ).map(([key, label]) => (
          <Switch
            key={key}
            label={label}
            checked={style.measure[key]}
            onChange={(on) =>
              restyle((next) => {
                next.measure[key] = on;
              })
            }
          />
        ))}
      </Section>
    );
  }
  const position = style.position;
  const number = (
    key: 'account' | 'lot' | 'risk' | 'leverage' | 'qtyPrecision',
    label: string,
    step = 1,
  ) => (
    <Row label={label}>
      <NumberField
        label={label}
        value={position[key]}
        step={step}
        onChange={(value) =>
          restyle((next) => {
            next.position[key] = value;
          })
        }
      />
    </Row>
  );
  return (
    <>
      <Section title={p.account}>
        {number('account', p.accountSize)}
        {number('lot', p.lotSize, 0.01)}
        {number('risk', position.riskPercent ? p.riskPercent : p.risk)}
        <Switch
          label={p.riskAsPercent}
          checked={position.riskPercent}
          onChange={(on) =>
            restyle((next) => {
              next.position.riskPercent = on;
              if (on && next.position.risk > 100) next.position.risk = 100;
            })
          }
        />
        {number('leverage', p.leverage, 0.01)}
        {number('qtyPrecision', p.qtyPrecision)}
      </Section>
      <Section title={p.display}>
        <Switch
          label={m.drawing.toolbar.compact}
          checked={position.compact}
          onChange={(on) =>
            restyle((next) => {
              next.position.compact = on;
            })
          }
        />
        <Switch
          label={p.alwaysShowStats}
          checked={position.alwaysStats}
          onChange={(on) =>
            restyle((next) => {
              next.position.alwaysStats = on;
            })
          }
        />
        <Row label={p.profitZone}>
          <ColorWell
            label={p.profitColor}
            color={position.profit}
            onChange={(color) =>
              restyle((next) => {
                next.position.profit = color;
              })
            }
          />
        </Row>
        <Row label={p.stopZone}>
          <ColorWell
            label={p.stopColor}
            color={position.stop}
            onChange={(color) =>
              restyle((next) => {
                next.position.stop = color;
              })
            }
          />
        </Row>
      </Section>
    </>
  );
}

function TextPage({ draft, style, restyle, change }: PageProps) {
  const m = useMessages();
  const p = m.drawing.properties;
  const caps = toolCaps(draft.tool);
  const typed = capsHas(caps, CAPS.TEXT);
  const text = style.text;
  return (
    <>
      {typed ? (
        <Section title={p.text}>
          <textarea
            aria-label={p.text}
            value={draft.text ?? ''}
            rows={3}
            onChange={(event) => change(withEditedText(draft, event.target.value))}
            className="w-full resize-y rounded-md border border-card-border bg-surface px-2 py-1 text-text outline-none focus:border-selected-stroke"
          />
          <Switch
            label={p.hideText}
            checked={style.hideText}
            onChange={(on) =>
              restyle((next) => {
                next.hideText = on;
              })
            }
          />
        </Section>
      ) : null}
      <Section title={p.font}>
        <Row label={p.color}>
          <ColorWell
            label={m.drawing.toolbar.textColor}
            color={text.color}
            onChange={(color) =>
              restyle((next) => {
                next.text.color = color;
              })
            }
          />
        </Row>
        <Row label={p.size}>
          <NumberField
            label={p.textSize}
            value={text.size}
            onChange={(size) =>
              restyle((next) => {
                next.text.size = Math.min(
                  Math.max(size, TEXT_SIZE_LIMITS.min),
                  TEXT_SIZE_LIMITS.max,
                );
              })
            }
          />
        </Row>
        <Switch
          label={m.drawing.toolbar.bold}
          checked={text.bold}
          onChange={(on) =>
            restyle((next) => {
              next.text.bold = on;
            })
          }
        />
        <Switch
          label={m.drawing.toolbar.italic}
          checked={text.italic}
          onChange={(on) =>
            restyle((next) => {
              next.text.italic = on;
            })
          }
        />
      </Section>
      {typed ? (
        <Section title={p.alignment}>
          <Choice<HorizontalAlign>
            label={p.horizontal}
            value={text.align}
            options={HORIZONTAL_ALIGNS}
            text={(align) => m.drawing.horizontalAligns[align]}
            onChange={(align) =>
              restyle((next) => {
                next.text.align = align;
              })
            }
          />
          <Choice<VerticalAlign>
            label={p.vertical}
            value={text.valign}
            options={VERTICAL_ALIGNS}
            text={(align) => m.drawing.verticalAligns[align]}
            onChange={(align) =>
              restyle((next) => {
                next.text.valign = align;
              })
            }
          />
          {capsHas(caps, CAPS.ORIENTATION) ? (
            <Choice<TextOrientation>
              label={p.orientation}
              value={text.orientation}
              options={TEXT_ORIENTATIONS}
              text={(o) => m.drawing.textOrientations[o]}
              onChange={(orientation) =>
                restyle((next) => {
                  next.text.orientation = orientation;
                })
              }
            />
          ) : null}
        </Section>
      ) : null}
      {capsHas(caps, CAPS.BOX) && typed ? (
        <Section title={p.box}>
          <Switch
            label={p.wrapText}
            checked={style.wrap}
            onChange={(on) =>
              restyle((next) => {
                next.wrap = on;
              })
            }
          />
          <Row label={p.width}>
            <NumberField
              label={p.boxWidth}
              value={style.boxWidth}
              onChange={(width) =>
                restyle((next) => {
                  next.boxWidth = width;
                })
              }
            />
          </Row>
        </Section>
      ) : null}
    </>
  );
}

function CoordinatesPage({ draft, change }: PageProps) {
  const m = useMessages();
  const p = m.drawing.properties;
  const listed = draft.anchors.slice(0, MAX_LISTED);
  return (
    <>
      {listed.map((anchor, index) => {
        const [time, price] = anchorReads(draft.tool, index);
        const label = anchorLabel(draft.tool, index, m);
        return (
          <Section key={`${draft.id}-${index}`} title={label}>
            {price ? (
              <Row label={p.price}>
                <NumberField
                  label={p.anchorPrice(label)}
                  value={anchor.price}
                  step={0.01}
                  onChange={(value) =>
                    change(withMovedAnchor(draft, index, { ...anchor, price: value }))
                  }
                />
              </Row>
            ) : null}
            {time ? (
              <Row label={p.dateUtc}>
                <input
                  type="datetime-local"
                  aria-label={p.anchorDate(label)}
                  value={utcMinuteText(anchor.time)}
                  onChange={(event) => {
                    const at = parseUtcMinute(event.target.value);
                    if (at !== null) change(withMovedAnchor(draft, index, { ...anchor, time: at }));
                  }}
                  className="h-7 rounded-md border border-card-border bg-surface px-2 text-text outline-none focus:border-selected-stroke coarse:h-11"
                />
              </Row>
            ) : null}
          </Section>
        );
      })}
      {draft.anchors.length > MAX_LISTED ? (
        <p className="text-caption text-text-secondary">
          {p.morePointsOnChart(draft.anchors.length - MAX_LISTED)}
        </p>
      ) : null}
    </>
  );
}

function VisibilityPage({ draft, change }: PageProps) {
  const m = useMessages();
  return (
    <Section title={m.drawing.properties.showOn}>
      {VISIBILITY_ROWS.map((row) => (
        <Switch
          key={row}
          label={m.drawing.visibility[row]}
          checked={showsRow(draft.visibility, row)}
          onChange={(shown) => change(withVisibility(draft, row, shown))}
        />
      ))}
    </Section>
  );
}

const PAGES: Readonly<Record<PropertyTab, (props: PageProps) => ReactNode>> = {
  style: StylePage,
  inputs: InputsPage,
  levels: LevelsPage,
  text: TextPage,
  coordinates: CoordinatesPage,
  visibility: VisibilityPage,
};

/** The dialog of one drawing, over its working copy. */
function PropertiesSheet({ original }: { readonly original: Drawing }) {
  const m = useMessages();
  const ui = useDrawingUi();
  const [draft, setDraft] = useState(original);
  const tabs = propertyTabs(draft.tool);
  const [tab, setTab] = useState<PropertyTab>(tabs[0] ?? 'visibility');
  const shown = tabs.includes(tab) ? tab : (tabs[0] ?? 'visibility');
  const session = ui.session;
  useEffect(() => {
    session?.setPreview(draft);
  }, [session, draft]);
  useEffect(() => () => session?.setPreview(null), [session]);
  const close = () => ui.openProperties(null);
  const ok = () => {
    if (session !== null) ui.apply(committed(session.drawings, original, draft));
    close();
  };
  const style = resolveDrawingStyle(draft.style);
  const props: PageProps = {
    draft,
    style,
    restyle: (edit) => setDraft(withEditedStyle(draft, edit)),
    change: setDraft,
  };
  const Page = PAGES[shown];
  const label = drawingToolLabel(draft.tool, m);
  return (
    <Dialog.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          // The chart stays in reach: a press on it leaves the dialog open.
          onInteractOutside={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !typing(event.target) &&
              !(event.target instanceof HTMLButtonElement)
            ) {
              event.preventDefault();
              ok();
            }
          }}
          className="fixed top-2 end-2 z-50 flex max-h-[calc(100dvh-16px)] w-[min(440px,calc(100vw-16px))] flex-col rounded-card bg-surface shadow-float sm:top-16 sm:end-4 sm:max-h-[calc(100dvh-80px)]"
        >
          <div className="flex items-center gap-3 px-4 pt-4 pb-3">
            <span className="text-text-secondary">
              {isDrawnTool(draft.tool) ? <ToolGlyph tool={draft.tool} size={20} /> : null}
            </span>
            <div className="flex flex-col">
              <Dialog.Title className="text-body font-semibold">{label}</Dialog.Title>
              <p className="text-caption text-text-secondary">{m.drawing.properties.subtitle}</p>
            </div>
          </div>
          {tabs.length > 1 ? (
            <div
              role="tablist"
              aria-label={m.drawing.properties.pagesLabel}
              className="flex flex-wrap gap-1 border-b border-separator px-3 pb-2"
            >
              {tabs.map((each) => (
                <button
                  key={each}
                  type="button"
                  role="tab"
                  aria-selected={each === shown}
                  onClick={() => setTab(each)}
                  className={cx(
                    'h-7 rounded-md px-2.5 text-text-secondary hover:bg-hover hover:text-text coarse:h-11',
                    each === shown && 'bg-selected text-text',
                  )}
                >
                  {m.drawing.properties.tabs[each]}
                </button>
              ))}
            </div>
          ) : null}
          <div
            role="tabpanel"
            aria-label={m.drawing.properties.tabs[shown]}
            className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4"
          >
            <Page {...props} />
          </div>
          <div className="flex justify-end gap-2 border-t border-separator px-4 py-3">
            <Button onClick={close}>{m.common.cancel}</Button>
            <Button tone="prominent" onClick={ok}>
              {m.common.ok}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The properties dialog, while one is asked for; none for a locked drawing or a newer row. */
export function PropertiesDialog() {
  const ui = useDrawingUi();
  const id = ui.properties;
  const original = propertiesOf(ui.state.drawings.find((row) => row.id === id));
  const unusable = id !== null && (original === null || original.locked === true);
  useEffect(() => {
    if (unusable) ui.openProperties(null);
  }, [unusable, ui]);
  if (original === null || unusable) return null;
  return <PropertiesSheet key={original.id} original={original} />;
}
