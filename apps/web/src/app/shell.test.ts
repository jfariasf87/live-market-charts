// The shell's own rules: features checked as they are found, the navigation for each layout, the
// theme, and where a sign-in may send someone back to.
import type { ChartStyle } from '@md/protocol/layout';
import { Bell, List, Settings } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { loginPath, safeNext } from '../auth/session.ts';
import type { Feature } from './feature.ts';
import { readFeatures } from './features.ts';
import { layoutFor, navEntries, PHONE_TABS, phoneTabs } from './nav.ts';
import {
  applyTheme,
  CHART_FONT,
  chartPalette,
  darker,
  defaultWicks,
  type ResolvedTheme,
  rememberedTheme,
  resolveTheme,
  seriesColors,
  THEME_CHOICES,
  THEME_STORAGE_KEY,
  themedStyle,
  WICK_SHADE,
} from './theme.ts';

function feature(id: string, order: number, phoneTab = false): Feature {
  return {
    id,
    routes: [{ path: id }],
    nav: { to: `/${id}`, label: id, icon: List, order, phoneTab },
  };
}

describe('features', () => {
  it('are found by folder and put in the navigation’s order', () => {
    const features = readFeatures({
      '../features/watchlist/feature.tsx': { feature: feature('watchlist', 20) },
      '../features/chart/feature.tsx': { feature: feature('chart', 10) },
      '../features/listener/feature.tsx': { feature: { id: 'listener' } },
    });
    expect(features.map((each) => each.id)).toEqual(['chart', 'watchlist', 'listener']);
  });

  it('refuse a module without a feature, a feature named after another folder, or two of a name', () => {
    expect(() => readFeatures({ '../features/chart/feature.tsx': {} })).toThrow(
      'exports no feature',
    );
    expect(() =>
      readFeatures({ '../features/chart/feature.tsx': { feature: feature('charts', 1) } }),
    ).toThrow('calls itself charts');
    expect(() =>
      readFeatures({
        '../features/a/feature.tsx': { feature: feature('a', 1) },
        '../features/a/feature.ts': { feature: feature('a', 2) },
      }),
    ).toThrow('Two features are called a');
  });

  it('refuse a nav entry that leads to none of the feature’s routes', () => {
    const lost: Feature = {
      ...feature('alerts', 1),
      nav: { to: '/alarms', label: 'Alerts', icon: Bell, order: 1 },
    };
    expect(() => readFeatures({ '../features/alerts/feature.tsx': { feature: lost } })).toThrow(
      'leads to /alarms',
    );
    const nested: Feature = {
      id: 'settings',
      routes: [{ path: 'settings', children: [{ path: 'sessions' }] }],
      nav: { to: '/settings/sessions', label: 'Settings', icon: Settings, order: 1 },
    };
    expect(readFeatures({ '../features/settings/feature.tsx': { feature: nested } })).toHaveLength(
      1,
    );
  });
});

describe('the navigation', () => {
  it('is laid out by the viewport’s width', () => {
    expect(layoutFor(390)).toBe('phone');
    expect(layoutFor(639)).toBe('phone');
    expect(layoutFor(640)).toBe('tablet');
    expect(layoutFor(1023)).toBe('tablet');
    expect(layoutFor(1024)).toBe('desktop');
  });

  it('lists the entries in their order', () => {
    const entries = navEntries([feature('b', 2), feature('a', 1), { id: 'quiet' }]);
    expect(entries.map((entry) => entry.label)).toEqual(['a', 'b']);
  });

  it('gives a phone its tabs, the asked-for first, and puts the rest under More', () => {
    const entries = navEntries([
      feature('chart', 1, true),
      feature('watchlist', 2, true),
      feature('editor', 3),
      feature('alerts', 4, true),
      feature('paper', 5),
      feature('portfolio', 6, true),
      feature('settings', 7),
    ]);
    const { tabs, more } = phoneTabs(entries);
    expect(tabs).toHaveLength(PHONE_TABS);
    expect(tabs.map((tab) => tab.label)).toEqual(['chart', 'watchlist', 'alerts', 'portfolio']);
    expect(more.map((entry) => entry.label)).toEqual(['editor', 'paper', 'settings']);
    // Few entries: every one is a tab, in order, whether it asked or not.
    const few = phoneTabs(navEntries([feature('x', 2), feature('y', 1, true)]));
    expect(few.tabs.map((tab) => tab.label)).toEqual(['y', 'x']);
    expect(few.more).toEqual([]);
  });
});

describe('the theme', () => {
  it('opens in the remembered choice, else the settings’ default', () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(rememberedTheme(storage('light'))).toBe('light');
    expect(rememberedTheme(storage('purple'))).toBe('dark');
    expect(rememberedTheme(storage(null))).toBe('dark');
    expect(rememberedTheme(null)).toBe('dark');
    expect(
      rememberedTheme({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe('dark');
  });

  it('is shown on the root and remembered', () => {
    const root = document.createElement('html');
    const kept = new Map<string, string>();
    applyTheme('system', root, { setItem: (key, value) => kept.set(key, value) });
    expect(root.dataset.theme).toBe('system');
    expect(kept.get(THEME_STORAGE_KEY)).toBe('system');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('gives charts DegenView’s palettes, the gradient leaning to the accent by 16 % or 10 %', () => {
    expect(chartPalette('dark').surface).toBe('rgb(20, 26, 28)');
    expect(chartPalette('dark').gradientBottom).toBe('rgb(18, 43, 64)');
    expect(chartPalette('light').gradientBottom).toBe('rgb(231, 243, 255)');
    expect(chartPalette('light').text).toBe('rgb(29, 29, 31)');
  });

  it('keeps Dark’s and Light’s chart palettes and series colours as they were, with the dark print UX-1 gave their price tags', () => {
    expect(chartPalette('dark')).toEqual({
      surface: 'rgb(20, 26, 28)',
      grid: 'rgb(36, 44, 48)',
      text: 'rgb(235, 235, 240)',
      textSecondary: 'rgb(152, 152, 157)',
      border: 'rgb(44, 53, 57)',
      watermark: 'rgba(255, 255, 255, 0.086)',
      crosshair: 'rgba(135, 135, 135, 0.6)',
      gradientBottom: 'rgb(18, 43, 64)',
      fontFamily: CHART_FONT,
      tagInk: 'rgb(20, 26, 28)',
    });
    expect(chartPalette('light')).toEqual({
      surface: 'rgb(255, 255, 255)',
      grid: 'rgb(236, 237, 240)',
      text: 'rgb(29, 29, 31)',
      textSecondary: 'rgb(110, 110, 115)',
      border: 'rgb(208, 209, 213)',
      watermark: 'rgba(0, 0, 0, 0.086)',
      crosshair: 'rgba(135, 135, 135, 0.6)',
      gradientBottom: 'rgb(231, 243, 255)',
      fontFamily: CHART_FONT,
      tagInk: 'rgb(29, 29, 31)',
    });
    for (const theme of ['dark', 'light'] as const) {
      expect(seriesColors(theme), theme).toEqual({ up: 0x30d158ff, down: 0xff453aff, line: null });
    }
  });

  it('remembers, resolves and shows VHS as a dark theme of its own', () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(THEME_CHOICES).toEqual(['system', 'light', 'dark', 'vhs']);
    expect(rememberedTheme(storage('vhs'))).toBe('vhs');
    expect(rememberedTheme(storage('VHS')), 'only the setting’s own spelling').toBe('dark');
    const root = document.createElement('html');
    const kept = new Map<string, string>();
    applyTheme('vhs', root, { setItem: (key, value) => kept.set(key, value) });
    expect(root.dataset.theme).toBe('vhs');
    expect(kept.get(THEME_STORAGE_KEY)).toBe('vhs');
    expect(resolveTheme('vhs', true)).toBe('vhs');
    expect(resolveTheme('vhs', false), 'whatever the device prefers').toBe('vhs');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(chartPalette('vhs')).not.toEqual(chartPalette('dark'));
    expect(chartPalette('vhs').surface).toBe('rgb(22, 19, 11)');
    expect(chartPalette('vhs').gradientBottom, 'leaning to the lamplight').toBe('rgb(55, 43, 19)');
    expect(seriesColors('vhs')).toEqual({ up: 0xfadc64ff, down: 0xff6040ff, line: 0xecdca0ff });
  });
});

type Rgb = readonly [number, number, number];

function unpackedRgb(color: number): Rgb {
  return [(color >>> 24) & 0xff, (color >>> 16) & 0xff, (color >>> 8) & 0xff];
}

function cssRgb(text: string): Rgb {
  const match = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(text);
  if (match === null) throw new Error(`No rgb() colour in ${text}.`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function linearChannel(channel: number): number {
  const share = channel / 255;
  return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: Rgb): number {
  return 0.2126 * linearChannel(red) + 0.7152 * linearChannel(green) + 0.0722 * linearChannel(blue);
}

function contrastRatio(first: Rgb, second: Rgb): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function allDefaultWickGroups(upWick: number, downWick: number) {
  const pair = { upWick, downWick };
  return {
    candles: pair,
    hollow: pair,
    volumeCandles: pair,
    heikinAshi: pair,
    renko: { candle: pair },
    lineBreak: { candle: pair },
    range: { candle: pair },
  };
}

describe('default wick colours', () => {
  it('darkens RGB channels toward black, clamps percent, keeps alpha and stays unsigned', () => {
    expect(darker(0x30d158ff, 20)).toBe(0x26a746ff);
    expect(darker(0xff453aff, 30)).toBe(0xb33029ff);
    expect(darker(0xff453a80, 20)).toBe(0xcc372e80);
    expect(darker(0x30d158ff, 0)).toBe(0x30d158ff);
    expect(darker(0xff453a80, 0)).toBe(0xff453a80);
    expect(darker(0x30d158ff, 100)).toBe(0x000000ff);
    expect(darker(0xff453a80, 100)).toBe(0x00000080);
    expect(darker(0x30d158ff, -25)).toBe(0x30d158ff);
    expect(darker(0x30d158ff, 150)).toBe(0x000000ff);
    const bright = darker(0xff453aff, 10);
    expect(bright).toBeGreaterThan(0x7fffffff);
    expect(bright).toBe(0xe63e34ff);
  });

  it('derives default wicks from the body colour in each theme’s shade', () => {
    expect(WICK_SHADE).toEqual({ dark: 20, light: 30, vhs: 20 });
    expect(defaultWicks({}, undefined, 'dark')).toEqual({ up: 0x26a746ff, down: 0xcc372eff });
    expect(defaultWicks({}, undefined, 'light')).toEqual({ up: 0x22923eff, down: 0xb33029ff });
    expect(defaultWicks({}, undefined, 'vhs')).toEqual({ up: 0xc8b050ff, down: 0xcc4d33ff });

    const withPalette: ChartStyle = { bullish: 0x4080c0ff, bearish: 0xa05020ff };
    expect(defaultWicks(withPalette, undefined, 'dark')).toEqual({
      up: darker(0x4080c0ff, 20),
      down: darker(0xa05020ff, 20),
    });
    expect(defaultWicks(withPalette, undefined, 'light')).toEqual({
      up: darker(0x4080c0ff, 30),
      down: darker(0xa05020ff, 30),
    });
    expect(defaultWicks(withPalette, undefined, 'vhs')).toEqual({
      up: darker(0x4080c0ff, 20),
      down: darker(0xa05020ff, 20),
    });

    expect(
      defaultWicks(withPalette, { upBody: 0x102030ff, downBody: 0x506070ff }, 'light'),
    ).toEqual({
      up: darker(0x102030ff, 30),
      down: darker(0x506070ff, 30),
    });
  });

  it('keeps default wicks distinct from their bodies and at least 3:1 against each theme’s surface', () => {
    for (const theme of ['dark', 'light', 'vhs'] as const satisfies readonly ResolvedTheme[]) {
      const surface = cssRgb(chartPalette(theme).surface);
      const series = seriesColors(theme);
      const wicks = defaultWicks({}, undefined, theme);
      expect(wicks.up, `${theme} up differs from body`).not.toBe(series.up);
      expect(wicks.down, `${theme} down differs from body`).not.toBe(series.down);
      expect(
        contrastRatio(unpackedRgb(wicks.up), surface),
        `${theme} up wick contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(unpackedRgb(wicks.down), surface),
        `${theme} down wick contrast`,
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('a chart’s style in the theme', () => {
  const own: ChartStyle = {
    bullish: 0x123456ff,
    axisDecimals: 2,
    line: { width: 3 },
    area: { line: 0x654321ff, top: 0x65432180 },
  };

  it('fills default wicks for all seven candle groups in Dark and Light without mutating the input', () => {
    expect(themedStyle({}, 'dark')).toEqual(allDefaultWickGroups(0x26a746ff, 0xcc372eff));
    expect(themedStyle({}, 'light')).toEqual(allDefaultWickGroups(0x22923eff, 0xb33029ff));

    const darkOwn = themedStyle(own, 'dark');
    expect(darkOwn).not.toBe(own);
    expect(darkOwn).toEqual({
      ...own,
      ...allDefaultWickGroups(darker(0x123456ff, 20), 0xcc372eff),
    });

    const lightOwn = themedStyle(own, 'light');
    expect(lightOwn).not.toBe(own);
    expect(lightOwn).toEqual({
      ...own,
      ...allDefaultWickGroups(darker(0x123456ff, 30), 0xb33029ff),
    });
  });

  it('takes the tape’s colours in VHS where it is on its defaults, fills wicks, and keeps the ones chosen', () => {
    expect(themedStyle({}, 'vhs')).toEqual({
      bullish: 0xfadc64ff,
      bearish: 0xff6040ff,
      line: { color: 0xecdca0ff },
      lineMarkers: { color: 0xecdca0ff },
      stepLine: { color: 0xecdca0ff },
      area: { line: 0xecdca0ff },
      ...allDefaultWickGroups(0xc8b050ff, 0xcc4d33ff),
    });
    expect(themedStyle(own, 'vhs')).toEqual({
      bullish: 0x123456ff,
      bearish: 0xff6040ff,
      axisDecimals: 2,
      line: { width: 3, color: 0xecdca0ff },
      lineMarkers: { color: 0xecdca0ff },
      stepLine: { color: 0xecdca0ff },
      area: { line: 0x654321ff, top: 0x65432180 },
      ...allDefaultWickGroups(darker(0x123456ff, 20), 0xcc4d33ff),
    });
    const chosen: ChartStyle = {
      bearish: 0x222222ff,
      line: { color: 0x111111ff },
      lineMarkers: { color: 0x333333ff },
      stepLine: { color: 0x444444ff },
    };
    expect(themedStyle(chosen, 'vhs')).toMatchObject(chosen);
    expect(own, 'the chart’s own style is left as it was').toEqual({
      bullish: 0x123456ff,
      axisDecimals: 2,
      line: { width: 3 },
      area: { line: 0x654321ff, top: 0x65432180 },
    });
  });

  it('keeps custom wick colours and preserves every other candle, Renko, Line Break and Range field', () => {
    const detailed: ChartStyle = {
      candles: {
        body: false,
        upBody: 0x104080ff,
        upWick: 0xaabbccff,
        colorByPreviousClose: true,
      },
      hollow: { border: false, downWick: 0x112233ff },
      volumeCandles: { wick: false },
      heikinAshi: { downBody: 0x802010ff },
      renko: {
        size: { method: 'traditional', amount: 5 },
        source: 'high_low',
        wicks: true,
        candle: { body: false, upWick: 0x445566ff },
      },
      lineBreak: {
        lines: 5,
        candle: { border: false, downWick: 0x778899ff },
      },
      range: {
        size: { method: 'percent', percent: 2 },
        look: 'bars',
        bars: { thin: true },
        candle: { upWick: 0xabcdef11, downWick: 0x12345678 },
      },
    };
    const snapshot = structuredClone(detailed);
    const drawn = themedStyle(detailed, 'dark');

    expect(drawn.candles).toEqual({
      body: false,
      upBody: 0x104080ff,
      upWick: 0xaabbccff,
      downWick: 0xcc372eff,
      colorByPreviousClose: true,
    });
    expect(drawn.hollow).toEqual({
      border: false,
      upWick: 0x26a746ff,
      downWick: 0x112233ff,
    });
    expect(drawn.volumeCandles).toEqual({
      wick: false,
      upWick: 0x26a746ff,
      downWick: 0xcc372eff,
    });
    expect(drawn.heikinAshi).toEqual({
      downBody: 0x802010ff,
      upWick: 0x26a746ff,
      downWick: darker(0x802010ff, 20),
    });
    expect(drawn.renko).toEqual({
      size: { method: 'traditional', amount: 5 },
      source: 'high_low',
      wicks: true,
      candle: { body: false, upWick: 0x445566ff, downWick: 0xcc372eff },
    });
    expect(drawn.lineBreak).toEqual({
      lines: 5,
      candle: { border: false, upWick: 0x26a746ff, downWick: 0x778899ff },
    });
    expect(drawn.range).toEqual({
      size: { method: 'percent', percent: 2 },
      look: 'bars',
      bars: { thin: true },
      candle: { upWick: 0xabcdef11, downWick: 0x12345678 },
    });
    expect(detailed, 'nested input objects are never mutated').toEqual(snapshot);
  });
});

describe('the way back after signing in', () => {
  it('is a page of this app, never another site or a sign-in page', () => {
    expect(safeNext('/chart?symbol=BTC')).toBe('/chart?symbol=BTC');
    expect(safeNext(null)).toBe('/');
    expect(safeNext('https://evil.example/')).toBe('/');
    expect(safeNext('//evil.example/')).toBe('/');
    expect(safeNext('/\\evil.example')).toBe('/');
    expect(safeNext('/login')).toBe('/');
    expect(safeNext('/setup?x=1')).toBe('/');
    expect(loginPath('/alerts/7')).toBe('/login?next=%2Falerts%2F7');
    expect(loginPath('/')).toBe('/login');
  });
});
