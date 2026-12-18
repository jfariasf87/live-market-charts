// Ported from DegenView src/ui/theme/mod.rs, src/model/tab/title.rs, src/store/drawing_template.rs (DrawingPrefs) and src/model/alert/mod.rs (AlertNotificationSettings) (GPL-3.0-only).
// The app settings: one document of preferences, every field optional with a documented default,
// saved field by field as the user changes them (no Save button).
import { z } from 'zod';
import { Revision, SourceId, Timeframe } from '../base/index.ts';
import { ChartType } from '../layout/index.ts';
import { defineRoutes } from '../route/index.ts';

/**
 * An IANA time zone name (`Europe/Madrid`, `America/New_York`, `UTC`). Whether the zone exists is
 * the runtime's to say; a name it does not know displays as UTC.
 */
export const TimeZoneName = z
  .string()
  .regex(/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/, 'not a time zone name');
export type TimeZoneName = z.infer<typeof TimeZoneName>;

/**
 * The app's themes: DegenView's `AppTheme` (`system` follows the device's light or dark setting)
 * and VHS, the look of a tape found in a hallway (Chartrooms' landing), a dark theme of its own.
 * A document saved before VHS holds one of the first three, which still read.
 */
export const THEMES = ['system', 'light', 'dark', 'vhs'] as const;

/** The fields, each optional; `SETTINGS_DEFAULTS` holds what an absent one means. */
const SettingsFields = {
  /**
   * The language of the browser app. `auto` follows the browser's languages (`navigator.languages`),
   * falling back to English when none is supported.
   */
  language: z.enum([
    'auto',
    'en',
    'es',
    'zh',
    'hi',
    'ar',
    'pt',
    'fr',
    'ru',
    'id',
    'de',
    'ja',
    'tr',
    'ko',
    'vi',
    'it',
    'pl',
    'uk',
    'th',
    'fa',
    'nl',
  ]),
  /** The app theme (Settings ▸ Appearance, and the frame's picker). */
  theme: z.enum(THEMES),
  /** How a chart tab names itself (DegenView's `TabTitleStyle`, Settings ▸ Appearance ▸ Tabs). */
  tabTitleStyle: z.enum([
    /** Symbol, direction, price and change, then the layout name. */
    'full',
    'symbol_only',
    'layout_only',
  ]),
  /**
   * The zone times are shown in: on chart axes, in lists and in the portfolio's daily points.
   * `local` is the zone of the device showing them.
   */
  timeZone: z.union([z.literal('local'), TimeZoneName]),
  /** The timeframe a new chart opens with. */
  defaultTimeframe: Timeframe,
  /** The chart type a new chart opens with. */
  defaultChartType: ChartType,
  /**
   * Whether drawing anchors snap to bar prices (DegenView's `MagnetMode`): `weak` snaps only when
   * the pointer is already near a price of the bar, `strong` always to the nearest one.
   */
  magnet: z.enum(['off', 'weak', 'strong']),
  /** Whether a drawing tool stays selected after one drawing (`DrawingPrefs::keep_drawing`). */
  keepDrawing: z.boolean(),
  /** The cursor over a plot (DegenView's `CursorMode`). */
  cursor: z.enum(['cross', 'dot', 'arrow', 'demonstration', 'eraser']),
  /** Whether a long press shows the values of the bar under it (`DrawingPrefs::values_tooltip`). */
  valuesTooltip: z.boolean(),
  /** Whether a chart counts down to its forming candle's close under the last price. */
  barCountdown: z.boolean(),
  /** Whether each chart of a grid has a title over it: its market, exchange and timeframe. */
  chartTitles: z.boolean(),
  /** The master switch for alert notifications (`AlertNotificationSettings::delivery_enabled`). */
  alertsEnabled: z.boolean(),
  /** Whether an alert plays a sound in an open app (`sound_enabled`). */
  alertSound: z.boolean(),
  /** Whether an alert shows a banner in an open app (`in_app_banners_enabled`). */
  alertBanners: z.boolean(),
  /** Whether alerts that ask for it go out by Web Push (in DegenView, macOS notifications). */
  alertPush: z.boolean(),
  /** Whether a paper fill plays a sound (DegenView's `PaperPrefs::fill_sound`). */
  paperFillSound: z.boolean(),
  /** Whether the portfolio hides its amounts (`portfolio.privacyMode`). */
  portfolioPrivacy: z.boolean(),
  /** Market data connectors turned off by the user in Settings ▸ Connectors. */
  disabledProviders: z.array(SourceId).max(32),
};

/** The settings document. A field that is absent has its `SETTINGS_DEFAULTS` value. */
export const Settings = z.object(SettingsFields).partial();
export type Settings = z.infer<typeof Settings>;

/** What every absent field means. */
export const SETTINGS_DEFAULTS: Readonly<Required<Settings>> = {
  language: 'auto',
  theme: 'dark',
  tabTitleStyle: 'full',
  timeZone: 'local',
  defaultTimeframe: '1h',
  defaultChartType: 'candles',
  magnet: 'off',
  keepDrawing: true,
  cursor: 'cross',
  valuesTooltip: true,
  barCountdown: true,
  chartTitles: true,
  alertsEnabled: true,
  alertSound: true,
  alertBanners: true,
  alertPush: true,
  paperFillSound: true,
  portfolioPrivacy: false,
  disabledProviders: [],
};

/** The response of both settings routes: the document and its revision. */
export const SettingsDocument = z.object({ revision: Revision, settings: Settings });
export type SettingsDocument = z.infer<typeof SettingsDocument>;

/**
 * The body of `PATCH /settings`: the fields to change, at least one. A value sets the field and
 * `null` puts it back to its default. Fields left out keep what is stored, so two tabs editing
 * different fields never undo each other: a keyed write, which sends no revision.
 */
export const SettingsPatch = z
  .object(
    Object.fromEntries(
      Object.entries(SettingsFields).map(([key, schema]) => [key, schema.nullable().optional()]),
    ) as {
      [K in keyof typeof SettingsFields]: z.ZodOptional<z.ZodNullable<(typeof SettingsFields)[K]>>;
    },
  )
  .refine((patch) => Object.keys(patch).length > 0, 'change at least one setting');
export type SettingsPatch = z.infer<typeof SettingsPatch>;

export const routes = defineRoutes({
  get: { method: 'GET', path: '/settings', response: SettingsDocument },
  update: { method: 'PATCH', path: '/settings', body: SettingsPatch, response: SettingsDocument },
});
