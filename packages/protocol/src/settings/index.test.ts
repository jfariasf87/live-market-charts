import { describe, expect, it } from 'vitest';
import {
  SETTINGS_DEFAULTS,
  Settings,
  SettingsDocument,
  SettingsPatch,
  THEMES,
  TimeZoneName,
} from './index.ts';

describe('settings', () => {
  it('documents a default for every field, and every default is valid', () => {
    expect(Object.keys(SETTINGS_DEFAULTS).sort()).toEqual(Object.keys(Settings.shape).sort());
    expect(Settings.parse(SETTINGS_DEFAULTS)).toEqual(SETTINGS_DEFAULTS);
  });

  it('round-trips a document holding only what the user changed', () => {
    const document = {
      revision: 12,
      settings: {
        theme: 'light',
        timeZone: 'Europe/Madrid',
        defaultTimeframe: '4h',
        defaultChartType: 'heikin_ashi',
        magnet: 'strong',
        alertPush: false,
      },
    } as const;
    expect(SettingsDocument.parse(JSON.parse(JSON.stringify(document)))).toEqual(document);
    expect(SettingsDocument.parse({ revision: 0, settings: {} })).toEqual({
      revision: 0,
      settings: {},
    });
  });

  it('patches fields with values, and puts them back to default with null', () => {
    const patch = { theme: 'system', magnet: null, portfolioPrivacy: true };
    expect(SettingsPatch.parse(JSON.parse(JSON.stringify(patch)))).toEqual(patch);
  });

  it('refuses an empty patch', () => {
    const result = SettingsPatch.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual([]);
  });

  it('takes the VHS theme, and reads the themes a version before it saved', () => {
    expect(THEMES).toEqual(['system', 'light', 'dark', 'vhs']);
    expect(Settings.parse({ theme: 'vhs' })).toEqual({ theme: 'vhs' });
    expect(SettingsPatch.parse({ theme: 'vhs' })).toEqual({ theme: 'vhs' });
    for (const theme of ['system', 'light', 'dark'] as const) {
      const saved = { revision: 3, settings: { theme, magnet: 'weak' } } as const;
      expect(SettingsDocument.parse(JSON.parse(JSON.stringify(saved))), theme).toEqual(saved);
    }
    expect(SETTINGS_DEFAULTS.theme, 'a new install still opens in Dark').toBe('dark');
  });

  it('refuses values the fields do not take', () => {
    expect(SettingsPatch.safeParse({ theme: 'blue' }).success).toBe(false);
    expect(SettingsPatch.safeParse({ theme: 'VHS' }).success).toBe(false);
    expect(SettingsPatch.safeParse({ defaultTimeframe: '1d' }).success).toBe(false);
    expect(SettingsPatch.safeParse({ defaultChartType: 'tick' }).success).toBe(false);
    expect(SettingsPatch.safeParse({ cursor: 'laser' }).success).toBe(false);
    expect(SettingsPatch.safeParse({ language: 'sv' }).success).toBe(false);
  });

  it('defaults language to auto and accepts every language code', () => {
    expect(SETTINGS_DEFAULTS.language).toBe('auto');
    expect(Settings.parse({ language: 'es' })).toEqual({ language: 'es' });
    expect(SettingsPatch.parse({ language: 'en' })).toEqual({ language: 'en' });
    expect(SettingsPatch.parse({ language: null })).toEqual({ language: null });
    const codes = 'en es zh hi ar pt fr ru id de ja tr ko vi it pl uk th fa nl'.split(' ');
    for (const language of codes) {
      expect(SettingsPatch.parse({ language })).toEqual({ language });
    }
  });

  it('reads IANA zone names and local', () => {
    for (const zone of ['UTC', 'Europe/Madrid', 'America/Argentina/Buenos_Aires', 'Etc/GMT+3']) {
      expect(TimeZoneName.safeParse(zone).success, zone).toBe(true);
    }
    for (const zone of ['', 'Madrid', 'Europe/', '+02:00', 'Europe/Madrid/Centro/Sur']) {
      expect(TimeZoneName.safeParse(zone).success, zone).toBe(false);
    }
    expect(Settings.parse({ timeZone: 'local' })).toEqual({ timeZone: 'local' });
  });

  it('accepts disabledProviders in settings and patches', () => {
    expect(SETTINGS_DEFAULTS.disabledProviders).toEqual([]);
    expect(Settings.parse({ disabledProviders: ['binance_futures', 'kalshi'] })).toEqual({
      disabledProviders: ['binance_futures', 'kalshi'],
    });
    expect(SettingsPatch.parse({ disabledProviders: ['frankfurter'] })).toEqual({
      disabledProviders: ['frankfurter'],
    });
    expect(SettingsPatch.safeParse({ disabledProviders: ['unknown_venue'] }).success).toBe(false);
  });
});
