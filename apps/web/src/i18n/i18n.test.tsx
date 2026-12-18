// Tests for internationalisation: language resolution (`auto` + `navigator.languages`), plural
// forms in English and Spanish, server error code translation, `<html lang>` & `document.title`
// sync, live language switching from Settings ▸ Appearance across features (and persistence), and
// canvas-painted Spanish text in `@md/chart`.
import { attachCrosshair } from '@md/chart/crosshair';
import { gather, paintAll, Rig } from '@md/chart/testing';
import { marketKey } from '@md/core/market/instrument';
import type { StoredDrawing } from '@md/protocol/drawing';
import type { ErrorCode } from '@md/protocol/errors';
import type { ProviderErrorKind } from '@md/protocol/market';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../api/client.ts';
import { useAppStore } from '../app/store.ts';
import {
  byText,
  cleanup,
  click,
  hasText,
  problemOf,
  render,
  settle,
  viewport,
} from '../app/testing.tsx';
import { feature as aboutFeature } from '../features/about/feature.tsx';
import { HOUR } from '../features/chart/testing.tsx';
import { DrawingServer, renderDrawingPage } from '../features/drawing-ui/testing.tsx';
import {
  pick,
  renderSettings,
  SettingsServer,
  selectLabelled,
  until,
} from '../features/settings/testing.tsx';
import { es } from './es.ts';
import {
  browserLanguages,
  catalogFor,
  createCatalogLoader,
  DEFAULT_LANGUAGE,
  describeError,
  describeErrorCode,
  describeProviderError,
  en,
  I18nProvider,
  isLanguageSetting,
  isSupportedLanguage,
  LANGUAGE_STORAGE_KEY,
  LANGUAGES,
  loadCatalog,
  type Messages,
  plural,
  rememberedLanguage,
  rememberLanguage,
  resolveLanguage,
  useLanguage,
  useMessages,
} from './index.ts';

beforeEach(() => {
  viewport(1280);
  localStorage.clear();
  document.documentElement.lang = '';
  document.documentElement.dir = '';
  document.title = '';
  useAppStore.setState({ theme: 'dark', language: 'auto' });
});

afterEach(cleanup);

/** The open time of the first bar the chart page's fake server serves. */
const CHART_START = 1_699_999_200_000;

describe('language registry and resolution', () => {
  it('lists the twenty languages in order, including their names and tags', () => {
    expect(LANGUAGES.map(({ code }) => code).join(' ')).toBe(
      'en es zh hi ar pt fr ru id de ja tr ko vi it pl uk th fa nl',
    );
    expect(LANGUAGES.slice(0, 3)).toEqual([
      { code: 'en', name: 'English', tag: 'en', direction: 'ltr' },
      { code: 'es', name: 'Español', tag: 'es', direction: 'ltr' },
      { code: 'zh', name: '简体中文', tag: 'zh-Hans', direction: 'ltr' },
    ]);
    expect(
      LANGUAGES.filter(({ direction }) => direction === 'rtl').map(({ code }) => code),
    ).toEqual(['ar', 'fa']);
    expect(DEFAULT_LANGUAGE).toBe('en');
  });

  it('loads Spanish on demand and makes the loaded catalog available by code', async () => {
    expect(catalogFor('en')).toBe(en);
    expect(await loadCatalog('es')).toBe(es);
    expect(catalogFor('es')).toBe(es);
  });

  it('validates supported language codes and settings', () => {
    expect(isSupportedLanguage('en')).toBe(true);
    expect(isSupportedLanguage('es')).toBe(true);
    expect(isSupportedLanguage('fr')).toBe(true);
    expect(isSupportedLanguage('sv')).toBe(false);
    expect(isSupportedLanguage('auto')).toBe(false);

    expect(isLanguageSetting('auto')).toBe(true);
    expect(isLanguageSetting('en')).toBe(true);
    expect(isLanguageSetting('es')).toBe(true);
    expect(isLanguageSetting('fr')).toBe(true);
    expect(isLanguageSetting('sv')).toBe(false);
    expect(isLanguageSetting(null)).toBe(false);
    expect(isLanguageSetting(42)).toBe(false);
  });

  it('resolves auto from navigator.languages and lets an explicit setting win', () => {
    expect(resolveLanguage('auto', ['es-CO', 'en-US'])).toBe('es');
    expect(resolveLanguage('auto', ['es_MX'])).toBe('es');
    expect(resolveLanguage('auto', ['  ES-AR  '])).toBe('es');
    expect(resolveLanguage('auto', ['fr-CA'])).toBe('fr');
    expect(resolveLanguage('auto', ['pt-PT'])).toBe('pt');
    expect(resolveLanguage('auto', ['de-DE', 'es-ES'])).toBe('de');
    expect(resolveLanguage('auto', ['en-GB', 'es-ES'])).toBe('en');
    expect(resolveLanguage('auto', [])).toBe('en');
    expect(resolveLanguage('auto')).toBe('en');

    expect(resolveLanguage('es', ['en-US'])).toBe('es');
    expect(resolveLanguage('en', ['es-CO'])).toBe('en');
    // The first browser language the app speaks, not only the first.
    expect(resolveLanguage('auto', ['sv-SE', 'es-CO'])).toBe('es');
  });

  it('speaks only languages whose catalog it has: an explicit or a browser choice without one is passed over', () => {
    const enAndEs = (code: string) => code === 'en' || code === 'es';
    expect(resolveLanguage('de', [], enAndEs)).toBe('en');
    expect(resolveLanguage('es', [], enAndEs)).toBe('es');
    expect(resolveLanguage('auto', ['de-DE', 'es-ES'], enAndEs)).toBe('es');
    expect(resolveLanguage('auto', ['de-DE'], enAndEs)).toBe('en');
  });

  it.each(['zh-CN', 'zh-SG', 'zh-Hans', 'zh'])('accepts %s for Simplified Chinese', (tag) => {
    expect(resolveLanguage('auto', [tag, 'es-CO'])).toBe('zh');
  });

  it.each(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-CN'])(
    'skips %s and considers the remaining browser languages',
    (tag) => {
      expect(resolveLanguage('auto', [tag, 'es-CO'])).toBe('es');
      expect(resolveLanguage('auto', [tag])).toBe('en');
    },
  );

  it('reads browserLanguages from navigator.languages and falls back to navigator.language', () => {
    const origLanguages = Object.getOwnPropertyDescriptor(navigator, 'languages');
    const origLanguage = Object.getOwnPropertyDescriptor(navigator, 'language');
    try {
      Object.defineProperty(navigator, 'languages', {
        configurable: true,
        value: ['es-CO', 'en-US'],
      });
      expect(browserLanguages()).toEqual(['es-CO', 'en-US']);

      Object.defineProperty(navigator, 'languages', { configurable: true, value: [] });
      Object.defineProperty(navigator, 'language', { configurable: true, value: 'es-MX' });
      expect(browserLanguages()).toEqual(['es-MX']);

      Object.defineProperty(navigator, 'language', { configurable: true, value: '' });
      expect(browserLanguages()).toEqual([]);
    } finally {
      if (origLanguages !== undefined) Object.defineProperty(navigator, 'languages', origLanguages);
      if (origLanguage !== undefined) Object.defineProperty(navigator, 'language', origLanguage);
    }
  });

  it('remembers and restores the language setting safely', () => {
    expect(rememberedLanguage(localStorage)).toBe('auto');
    rememberLanguage('es', localStorage);
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('es');
    expect(rememberedLanguage(localStorage)).toBe('es');

    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'sv');
    expect(rememberedLanguage(localStorage)).toBe('auto');
    expect(rememberedLanguage(null)).toBe('auto');

    const broken: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(rememberedLanguage(broken)).toBe('auto');
    expect(() => rememberLanguage('es', broken)).not.toThrow();
  });
});

it.each([
  ['en', 'other one other other other other other'],
  ['es', 'other one other other other other other'],
  ['zh', 'other other other other other other other'],
  ['hi', 'one one other other other other other'],
  ['ar', 'zero one two few many many other'],
  ['pt', 'one one other other other other other'],
  ['fr', 'one one other other other other other'],
  ['ru', 'many one few many many one one'],
  ['id', 'other other other other other other other'],
  ['de', 'other one other other other other other'],
  ['ja', 'other other other other other other other'],
  ['tr', 'other one other other other other other'],
  ['ko', 'other other other other other other other'],
  ['vi', 'other other other other other other other'],
  ['it', 'other one other other other other other'],
  ['pl', 'many one few many many many many'],
  ['uk', 'many one few many many one one'],
  ['th', 'other other other other other other other'],
  ['fa', 'one one other other other other other'],
  ['nl', 'other one other other other other other'],
] as const)('selects %s plural categories for the sample counts', (language, expected) => {
  const forms = { zero: 'zero', one: 'one', two: 'two', few: 'few', many: 'many', other: 'other' };
  expect([0, 1, 2, 5, 11, 21, 101].map((n) => plural(language, n, forms)).join(' ')).toBe(expected);
});

it('shares a pending import and retries after a load failure', async () => {
  const load = vi
    .fn<() => Promise<Messages>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(es);
  const catalogs = createCatalogLoader(en, { es: load });
  const request = catalogs.load('es');
  expect(catalogs.load('es')).toBe(request);
  await expect(request).rejects.toThrow('offline');
  expect(catalogs.get('es')).toBeUndefined();
  expect(await catalogs.load('es')).toBe(es);
  expect(await catalogs.load('es')).toBe(es);
  expect(load).toHaveBeenCalledTimes(2);
});

describe('plural', () => {
  it('picks the right plural form in English and Spanish', () => {
    expect(plural('en', 0, { one: '1 market', other: '0 markets' })).toBe('0 markets');
    expect(plural('en', 1, { one: '1 market', other: '1 markets' })).toBe('1 market');
    expect(plural('en', 2, { one: '1 market', other: '2 markets' })).toBe('2 markets');
    expect(plural('en', 1, { other: 'fallback' })).toBe('fallback');

    expect(plural('es', 0, { one: '1 mercado', other: '0 mercados' })).toBe('0 mercados');
    expect(plural('es', 1, { one: '1 mercado', other: '1 mercados' })).toBe('1 mercado');
    expect(plural('es', 2, { one: '1 mercado', other: '2 mercados' })).toBe('2 mercados');
    expect(plural('es', 1, { other: 'respaldo' })).toBe('respaldo');

    expect(en.drawingCanvas.bars(1)).toBe('1 bar');
    expect(en.drawingCanvas.bars(5)).toBe('5 bars');
    expect(es.drawingCanvas.bars(1)).toBe('1 barra');
    expect(es.drawingCanvas.bars(5)).toBe('5 barras');
  });
});

describe('server error translation', () => {
  it('translates known codes through the catalog and falls back for unknown or prototype keys', () => {
    expect(describeErrorCode('unknown_market', en)).toBe(en.errors.codes.unknown_market);
    expect(describeErrorCode('unknown_market', es)).toBe(es.errors.codes.unknown_market);
    expect(describeErrorCode('made_up_code', en)).toBe(en.errors.unknown);
    expect(describeErrorCode('made_up_code', es)).toBe(es.errors.unknown);
    expect(describeErrorCode('toString', en)).toBe(en.errors.unknown);
    expect(describeErrorCode(null, en)).toBe(en.errors.unknown);
    expect(describeErrorCode(undefined, es)).toBe(es.errors.unknown);
  });

  it('translates every ProviderErrorKind through the catalog', () => {
    const expected: Record<ProviderErrorKind, (m: typeof en) => string> = {
      network: (m) => m.errors.codes.provider_unavailable,
      data: (m) => m.errors.codes.provider_data_error,
      missing_key: (m) => m.errors.codes.provider_missing_key,
      unsupported_timeframe: (m) => m.errors.codes.unsupported_timeframe,
      rate_limited: (m) => m.errors.codes.provider_rate_limited,
      region_blocked: (m) => m.errors.codes.provider_region_blocked,
      unknown_market: (m) => m.errors.codes.unknown_market,
      disabled: (m) => m.errors.unknown,
      other: (m) => m.errors.unknown,
    };
    for (const [kind, pickMsg] of Object.entries(expected)) {
      expect(describeProviderError(kind as ProviderErrorKind, en)).toBe(pickMsg(en));
      expect(describeProviderError(kind as ProviderErrorKind, es)).toBe(pickMsg(es));
    }
  });

  it('never leaks raw server English text from ApiFailure', () => {
    const raw = 'Raw server English error text';
    expect(describeError(new Error(raw), es)).toBe(es.errors.unknown);
    expect(describeError(new ApiFailure('network', raw), es)).toBe(es.errors.network);
    expect(describeError(new ApiFailure('malformed', raw), es)).toBe(es.errors.malformed);
    expect(describeError(new ApiFailure('aborted', raw), es)).toBe(es.errors.aborted);
    expect(describeError(new ApiFailure('problem', raw, problemOf('rate_limited')), es)).toBe(
      es.errors.codes.rate_limited,
    );
    expect(
      describeError(
        new ApiFailure('problem', raw, {
          type: '/problems/unknown_code',
          title: 'Unknown',
          status: 500,
          code: 'unknown_code' as ErrorCode,
        }),
        es,
      ),
    ).toBe(es.errors.unknown);
  });
});

describe('I18nProvider', () => {
  function Probe() {
    const m = useMessages();
    const lang = useLanguage();
    return (
      <div>
        <span data-testid="lang">{lang}</span>
        <span data-testid="save">{m.common.save}</span>
      </div>
    );
  }

  it('sets <html lang>, updates default document.title, and follows browser languages for auto', () => {
    render(
      <I18nProvider setting="auto" browser={['es-CO']}>
        <Probe />
      </I18nProvider>,
    );
    expect(document.documentElement.lang).toBe('es');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.title).toBe(es.common.appName);
    expect(document.querySelector('[data-testid="lang"]')?.textContent).toBe('es');
    expect(document.querySelector('[data-testid="save"]')?.textContent).toBe('Guardar');

    cleanup();
    document.title = 'Custom Page Title';
    render(
      <I18nProvider setting="auto" browser={['sv-SE']}>
        <Probe />
      </I18nProvider>,
    );
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Custom Page Title');
    expect(document.querySelector('[data-testid="lang"]')?.textContent).toBe('en');
    expect(document.querySelector('[data-testid="save"]')?.textContent).toBe('Save');
  });

  it('holds the first render until the catalog arrives and sets both lang and dir on each switch', async () => {
    const arabic = Promise.withResolvers<Messages>();
    const catalogs = createCatalogLoader(en, {
      ar: () => arabic.promise,
      fa: async () => es,
      zh: async () => es,
    });
    const view = render(
      <I18nProvider setting="ar" catalogs={catalogs}>
        <Probe />
      </I18nProvider>,
    );
    expect(document.querySelector('[data-testid="lang"]')).toBeNull();
    await act(async () => arabic.resolve(es));
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.querySelector('[data-testid="lang"]')?.textContent).toBe('ar');
    view.rerender(
      <I18nProvider setting="fa" catalogs={catalogs}>
        <Probe />
      </I18nProvider>,
    );
    await until(() => document.documentElement.lang === 'fa');
    expect(document.documentElement.dir).toBe('rtl');
    view.rerender(
      <I18nProvider setting="zh" catalogs={catalogs}>
        <Probe />
      </I18nProvider>,
    );
    await until(() => document.documentElement.lang === 'zh-Hans');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('Settings language switch', () => {
  it('switches the app to Spanish at once, updates <html lang>, and saves the setting', async () => {
    const server = new SettingsServer();
    await renderSettings('/settings/appearance', server, {
      features: [aboutFeature],
    });

    expect(document.documentElement.lang).toBe('en');
    expect(hasText('Appearance')).toBe(true);
    expect(hasText('Language')).toBe(true);
    expect(hasText('About')).toBe(true);

    const languageSelect = selectLabelled('Language');
    // Automatic, then each language that has its catalogs, by its own name, in the list's order.
    expect([...languageSelect.options].map((option) => option.textContent)).toEqual([
      'Automatic',
      'English',
      'Español',
      '简体中文',
      'हिन्दी',
      'العربية',
      'Português (Brasil)',
      'Français',
      'Русский',
      'Bahasa Indonesia',
      'Deutsch',
      '日本語',
      'Türkçe',
      '한국어',
      'Tiếng Việt',
      'Italiano',
      'Polski',
      'Українська',
      'ไทย',
      'فارسی',
      'Nederlands',
    ]);

    await pick(languageSelect, 'es');
    await settle();

    expect(document.documentElement.lang).toBe('es');
    expect(server.patches).toEqual([{ language: 'es' }]);
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('es');

    // Settings page and navigation switch at once without a reload.
    expect(hasText('Apariencia')).toBe(true);
    expect(hasText('Idioma')).toBe(true);
    expect(hasText('Tema')).toBe(true);
    expect(hasText('Ajustes')).toBe(true);
    expect(hasText('Acerca de')).toBe(true);

    // Navigating to another feature renders Spanish immediately.
    await click(byText('Acerca de'));
    await until(() => hasText(es.about.downloadSource));
    expect(hasText(es.about.sourceTitle)).toBe(true);
    expect(hasText(es.about.thirdPartyTitle)).toBe(true);
  });

  it('keeps the current language on failure and saves a successful retry', async () => {
    const pending = Promise.withResolvers<Messages>();
    const catalogs = createCatalogLoader(en, {
      es: vi
        .fn<() => Promise<Messages>>()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(es),
    });
    const server = new SettingsServer();
    await renderSettings('/settings/appearance', server, { catalogs });

    const select = selectLabelled('Language');
    await pick(select, 'es');
    expect(select.getAttribute('aria-busy')).toBe('true');
    expect(select.disabled).toBe(true);
    expect(document.documentElement.lang).toBe('en');
    expect(server.patches).toEqual([]);
    await act(async () => pending.reject(new Error('offline')));

    expect(select.value).toBe('auto');
    expect(select.disabled).toBe(false);
    expect(hasText(en.settings.appearance.languageLoadFailed)).toBe(true);
    expect(document.documentElement.lang).toBe('en');
    expect(server.patches).toEqual([]);
    await pick(select, 'es');
    await until(() => document.documentElement.lang === 'es');
    expect(server.patches).toEqual([{ language: 'es' }]);
    expect(selectLabelled('Idioma')).toBe(select);
  });
});

describe('the saved language', () => {
  it('applies the language saved in the settings when a browser opens the app', async () => {
    // A browser that remembers nothing (`auto`, English) and an account that chose Spanish.
    const server = new SettingsServer();
    server.settings = { language: 'es' };
    await renderSettings('/settings/appearance', server);
    await until(() => document.documentElement.lang === 'es');
    expect(hasText('Apariencia')).toBe(true);
    expect(useAppStore.getState().language).toBe('es');
  });
});

describe('a language switch on the chart page', () => {
  it('repaints the chart’s and the drawings’ canvas words without making them again', async () => {
    const server = new DrawingServer();
    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const measure: StoredDrawing = {
      id: 'measure',
      tool: 'date_and_price_range',
      anchors: [
        { time: CHART_START + 100 * HOUR, price: 120 },
        { time: CHART_START + 120 * HOUR, price: 140 },
      ],
    };
    server.sets.set(marketKey(market), { market, revision: 1, drawings: [measure] });
    const page = await renderDrawingPage({ server });
    const rig = page.rig();
    await until(() => rig.engine.frame().drawings.list.length > 0);
    const words = (): string[] => {
      const painted = paintAll(rig.engine);
      return [
        ...gather(painted.scene.displayList()).texts,
        ...gather(painted.overlay.displayList()).texts,
      ].map((entry) => entry.text);
    };
    expect(words().join(' | ')).toContain(en.drawingCanvas.bars(21));

    await act(async () => useAppStore.getState().setLanguage('es'));
    await settle();

    expect(rig.engine.frame().text).toBe(es.chartCanvas);
    expect(words().join(' | ')).toContain(es.drawingCanvas.bars(21));
    expect(words().join(' | ')).not.toContain(en.drawingCanvas.bars(21));
    expect(page.rigs, 'the same chart, not a new one').toHaveLength(1);
  });
});

describe('chart canvas Spanish text', () => {
  it('paints crosshair readout words from the Spanish catalog and updates live via setText', () => {
    const rig = new Rig();
    attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
    rig.engine.setText(es.chartCanvas);

    const plot = rig.engine.frame().plot;
    const center = { x: plot.x + plot.width / 2, y: plot.y + plot.height / 2 };
    rig.send('move', center);

    const spanishTexts = gather(paintAll(rig.engine).overlay.displayList()).texts.map((entry) =>
      entry.text.trim(),
    );
    expect(spanishTexts).toContain(es.chartCanvas.high);
    expect(spanishTexts).toContain(es.chartCanvas.low);

    // Switching back to English updates the canvas without rebuilding the chart.
    act(() => {
      rig.engine.setText(en.chartCanvas);
    });
    const englishTexts = gather(paintAll(rig.engine).overlay.displayList()).texts.map((entry) =>
      entry.text.trim(),
    );
    expect(englishTexts).toContain(en.chartCanvas.high);
    expect(englishTexts).not.toContain(es.chartCanvas.high);
  });
});
