// Ported from DegenView src/ui/settings/appearance.rs (the theme) and src/ui/settings/window.rs
// (`NotificationSwitch`: the Notifications page's switches, and its Paper trading card)
// (GPL-3.0-only).
// The sections of the settings document: Appearance, Charts, Notifications, Paper Trading and
// Portfolio. Each control saves as it changes, and every field one writes is one the app follows:
// `tabTitleStyle` has no control until something reads it. The theme shows at once, before its
// write is answered.
import { CURSOR_MODES, cursorPersists } from '@md/chart/api';
import { MAGNET_MODES } from '@md/core/drawing/magnet';
import { parseTimeframe } from '@md/core/market/timeframe';
import { V1_CHART_TYPES } from '@md/protocol/layout';
import type { ReactNode } from 'react';
import { useAppStore } from '../../app/store.ts';
import { THEME_CHOICES } from '../../app/theme.ts';
import {
  browserLanguages,
  LANGUAGES,
  type Messages,
  resolveLanguage,
  useCatalogLoader,
  useMessages,
} from '../../i18n/index.ts';
import { Card } from '../../ui/Card.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import { usePaperUi } from '../paper/store.ts';
import {
  type Reading,
  SegmentedSetting,
  SelectSetting,
  SwitchSetting,
  TextSetting,
  TimeZoneSetting,
  useSetting,
} from './fields.tsx';
import type { SettingValue } from './saving.ts';

/** A titled group of settings in one card. */
function Group({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {title === undefined ? null : <h2 className="px-1 text-body font-semibold">{title}</h2>}
      <Card className="divide-y divide-separator">{children}</Card>
    </section>
  );
}

// MARK: Appearance

/** Appearance: the language, the theme and the time zone. */
export function AppearanceSection() {
  const m = useMessages();
  const setTheme = useAppStore((state) => state.setTheme);
  const setLanguage = useAppStore((state) => state.setLanguage);
  const catalogs = useCatalogLoader();
  const languageOptions = [
    { value: 'auto' as const, label: m.settings.appearance.languageAuto },
    ...LANGUAGES.filter((entry) => catalogs.supports(entry.code)).map((entry) => ({
      value: entry.code,
      label: entry.name,
      lang: entry.tag,
      dir: entry.direction,
    })),
  ];
  const themeOptions = THEME_CHOICES.map((theme) => ({
    value: theme,
    label: m.settings.appearance.themes[theme],
  }));
  return (
    <Group>
      <SelectSetting
        field="language"
        title={m.settings.appearance.languageTitle}
        hint={m.settings.appearance.languageHint}
        options={languageOptions}
        prepare={async (choice) => {
          const code = resolveLanguage(choice, browserLanguages(), catalogs.supports);
          await catalogs.load(code);
        }}
        onChosen={setLanguage}
      />
      <SegmentedSetting
        field="theme"
        title={m.settings.appearance.themeTitle}
        hint={m.settings.appearance.themeHint}
        options={themeOptions}
        onChosen={setTheme}
      />
      <TimeZoneSetting
        title={m.settings.appearance.timeZoneTitle}
        hint={m.settings.appearance.timeZoneHint}
      />
    </Group>
  );
}

// MARK: Charts

function readTimeframe(text: string, m: Messages): Reading<SettingValue<'defaultTimeframe'>> {
  const parsed = parseTimeframe(text);
  return parsed.ok
    ? { ok: true, value: parsed.value }
    : { ok: false, error: m.timeframe.error(parsed.error) };
}

/** The chart types a new chart can open as: the ones this version draws, and the saved one. */
function chartTypeOptions(saved: SettingValue<'defaultChartType'>, m: Messages) {
  const drawn: readonly SettingValue<'defaultChartType'>[] = V1_CHART_TYPES;
  const types = drawn.includes(saved) ? drawn : [...drawn, saved];
  return types.map((type) => ({
    value: type,
    label: drawn.includes(type)
      ? m.chartTypes[type]
      : m.settings.charts.chartTypeFallback(m.chartTypes[type]),
  }));
}

function ChartTypeSetting() {
  const m = useMessages();
  const type = useSetting('defaultChartType');
  return (
    <SelectSetting
      field="defaultChartType"
      title={m.settings.charts.chartTypeTitle}
      hint={m.settings.charts.chartTypeHint}
      options={chartTypeOptions(type.value, m)}
    />
  );
}

/** Charts: what a new chart opens with, and the drawing preferences. */
export function ChartsSection() {
  const m = useMessages();
  const magnets = MAGNET_MODES.map((mode) => ({
    value: mode,
    label: m.settings.charts.magnets[mode],
  }));
  const cursors = CURSOR_MODES.filter(cursorPersists).map((mode) => ({
    value: mode,
    label: m.settings.charts.cursors[mode],
  }));
  return (
    <>
      <Group title={m.settings.charts.newChartsGroup}>
        <TextSetting
          field="defaultTimeframe"
          title={m.settings.charts.timeframeTitle}
          hint={m.settings.charts.timeframeHint}
          read={(text) => readTimeframe(text, m)}
          describe={m.timeframe.describe}
          placeholder={m.settings.charts.timeframePlaceholder}
        />
        <ChartTypeSetting />
      </Group>
      <Group title={m.settings.charts.drawingGroup}>
        <SegmentedSetting
          field="magnet"
          title={m.settings.charts.magnetTitle}
          hint={m.settings.charts.magnetHint}
          options={magnets}
        />
        <SwitchSetting
          field="keepDrawing"
          title={m.settings.charts.keepDrawingTitle}
          hint={m.settings.charts.keepDrawingHint}
        />
        <SegmentedSetting
          field="cursor"
          title={m.settings.charts.cursorTitle}
          hint={m.settings.charts.cursorHint}
          options={cursors}
        />
        <SwitchSetting
          field="valuesTooltip"
          title={m.settings.charts.valuesTooltipTitle}
          hint={m.settings.charts.valuesTooltipHint}
        />
      </Group>
      <Group title={m.settings.charts.priceAxisGroup}>
        <SwitchSetting
          field="barCountdown"
          title={m.settings.charts.countdownTitle}
          hint={m.settings.charts.countdownHint}
        />
      </Group>
      <Group title={m.layout.grid.title}>
        <SwitchSetting
          field="chartTitles"
          title={m.settings.charts.titlesTitle}
          hint={m.settings.charts.titlesHint}
        />
      </Group>
    </>
  );
}

// MARK: Notifications

/** Notifications: whether alerts are delivered, and how. */
export function NotificationsSection() {
  const m = useMessages();
  return (
    <Group title={m.settings.notifications.deliveryGroup}>
      <SwitchSetting
        field="alertsEnabled"
        title={m.settings.notifications.deliveryTitle}
        hint={m.settings.notifications.deliveryHint}
      />
      <SwitchSetting
        field="alertSound"
        title={m.settings.notifications.soundTitle}
        hint={m.settings.notifications.soundHint}
      />
      <SwitchSetting
        field="alertBanners"
        title={m.settings.notifications.bannersTitle}
        hint={m.settings.notifications.bannersHint}
      />
      <SwitchSetting
        field="alertPush"
        title={m.settings.notifications.pushTitle}
        hint={m.settings.notifications.pushHint}
      />
    </Group>
  );
}

// MARK: Paper trading

/** Paper Trading: the fill sound, and where each account's own settings are. */
export function PaperTradingSection() {
  const m = useMessages();
  const openPanel = usePaperUi((state) => state.setPanelOpen);
  return (
    <>
      <Group>
        <SwitchSetting
          field="paperFillSound"
          title={m.settings.paperTrading.fillSoundTitle}
          hint={m.settings.paperTrading.fillSoundHint}
        />
      </Group>
      <Group title={m.settings.paperTrading.accountsGroup}>
        <div className="flex flex-col items-start gap-2 p-4">
          <p className="text-text-secondary">{m.settings.paperTrading.accountsHint}</p>
          <TextLink
            to="/chart"
            onClick={() => openPanel(true)}
            className="inline-flex items-center coarse:min-h-11"
          >
            {m.settings.paperTrading.openPanel}
          </TextLink>
        </div>
      </Group>
    </>
  );
}

// MARK: Portfolio

/** Portfolio: whether its amounts are hidden. */
export function PortfolioSection() {
  const m = useMessages();
  return (
    <Group>
      <SwitchSetting
        field="portfolioPrivacy"
        title={m.settings.portfolio.hideAmountsTitle}
        hint={m.settings.portfolio.hideAmountsHint}
      />
    </Group>
  );
}
