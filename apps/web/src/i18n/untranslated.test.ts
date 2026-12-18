import { expect, it } from 'vitest';
import { CATALOGS, en, LANGUAGES } from './index.ts';
import { untranslated } from './test/untranslated.ts';

const localized = LANGUAGES.filter(({ code }) => code !== 'en' && CATALOGS.supports(code));

it.each(localized)('translates the personal catalog in $code', async ({ code }) => {
  expect(untranslated(en, await CATALOGS.load(code), 'base', code)).toEqual([]);
});

it('finds a literal and an interpolated message reverted to English in Spanish', async () => {
  const spanish = await CATALOGS.load('es');
  expect(
    untranslated(
      en,
      {
        ...spanish,
        common: { ...spanish.common, save: en.common.save },
        drawingCanvas: { ...spanish.drawingCanvas, bars: en.drawingCanvas.bars },
      },
      'base',
      'es',
    ),
  ).toEqual(['base.common.save', 'base.drawingCanvas.bars']);
});

it.each(localized)('notices a message reverted to English in $code', async ({ code }) => {
  const catalog = await CATALOGS.load(code);
  const reverted = { ...catalog, common: { ...catalog.common, save: en.common.save } };
  expect(untranslated(en, reverted, 'base', code)).toContain('base.common.save');
});

it('loads each language its own catalog', async () => {
  const catalogs = await Promise.all(localized.map(({ code }) => CATALOGS.load(code)));
  const saves = catalogs.map((catalog) => catalog.common.save);
  // Two languages may share a word, but never every word: each catalog is a different text.
  expect(new Set(catalogs.map((catalog) => JSON.stringify(catalog))).size).toBe(localized.length);
  expect(saves.every((save) => save !== en.common.save)).toBe(true);
});
