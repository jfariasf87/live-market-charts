// The chart settings' edits of a chart's style and canvas (`ChartConfig.style`, `.canvas`). Both
// are sparse: an absent field takes its default, so each edit sets one field and leaves out what
// is back at its default, and a chart put back to its defaults stores nothing.
import {
  CHART_STYLE_DEFAULTS,
  type CHART_TYPE_SETTINGS_KEY,
  type ChartStyle,
  type ChartType,
  type SizeMethod,
  type SizeRule,
} from '@md/protocol/layout';

/** A field edit: `undefined` takes the field out, back to its default. */
type Patch<T> = { readonly [K in keyof T]?: T[K] | undefined };

function isEmptyObject(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

/**
 * `value` with `patch` over it: a field patched to `undefined` goes, and so does one patched to an
 * object with no field left. The fields `patch` does not name stay as they are, unknown ones too.
 */
export function patched<T extends object>(value: T | undefined, patch: Patch<T>): T {
  const next: Record<string, unknown> = { ...value };
  for (const [key, field] of Object.entries(patch)) {
    if (field === undefined || isEmptyObject(field)) delete next[key];
    else next[key] = field;
  }
  return next as T;
}

/** `value`, or `undefined` when it is `fallback`: what a sparse field holds. */
export function unlessDefault<T>(value: T, fallback: T): T | undefined {
  return value === fallback ? undefined : value;
}

/** A `ChartStyle` field that holds one chart type's own settings. */
export type TypeSettingsKey = (typeof CHART_TYPE_SETTINGS_KEY)[ChartType];

/** `style` with the settings at `key` (a chart type's, `CHART_TYPE_SETTINGS_KEY`) patched. */
export function withTypeSettings<Key extends TypeSettingsKey>(
  style: ChartStyle,
  key: Key,
  patch: Patch<NonNullable<ChartStyle[Key]>>,
): ChartStyle {
  const held = style[key] as object | undefined;
  return patched(style, { [key]: patched(held, patch as Patch<object>) } as Patch<ChartStyle>);
}

/** `style` with the Renko brick sized as `patch` says, defaults left out. */
export function withBrickRule(style: ChartStyle, patch: Patch<SizeRule>): ChartStyle {
  const defaults = CHART_STYLE_DEFAULTS.renko.size;
  const next = patched(style.renko?.size, patch);
  const rule: Patch<SizeRule> = {
    method: unlessDefault<SizeMethod | undefined>(next.method, defaults.method),
    amount: unlessDefault(next.amount, defaults.amount),
    atrLength: unlessDefault(next.atrLength, defaults.atrLength),
    percent: unlessDefault(next.percent, defaults.percent),
  };
  return withTypeSettings(style, 'renko', { size: patched(next, rule) });
}

/** `style` with the settings at `key` replaced by `settings`, left out when it holds nothing. */
export function replaced<Key extends TypeSettingsKey>(
  style: ChartStyle,
  key: Key,
  settings: NonNullable<ChartStyle[Key]>,
): ChartStyle {
  return patched(style, { [key]: settings } as Patch<ChartStyle>);
}

/**
 * A number typed into a setting, if it is one the setting takes: finite, within `min..max`, and
 * whole when `whole`.
 */
export function typedNumber(
  text: string,
  limits: { readonly min: number; readonly max: number; readonly whole?: boolean },
): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < limits.min || value > limits.max) return null;
  if (limits.whole === true && !Number.isInteger(value)) return null;
  return value;
}
