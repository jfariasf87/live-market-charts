// Tests of the Settings page over the shell's fake server: every section's controls show the saved
// values or the defaults; a change writes its one field and the cache takes the answer; a typed
// value is written once after its pause; a failed write says so and keeps the choice; Restore
// default writes `null`; the theme shows at once; sessions are listed and signed out; the password is changed; the navigation entry,
// the loading, failed and empty states; and the page on a phone.
import { SETTINGS_DEFAULTS, type SettingsDocument } from '@md/protocol/settings';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SETTINGS_KEY } from '../../app/settings.ts';
import { useAppStore } from '../../app/store.ts';
import {
  allByText,
  button,
  byLabel,
  byText,
  cleanup,
  click,
  hasText,
  settle,
  type,
  viewport,
} from '../../app/testing.tsx';
import { TEXT_PAUSE_MS } from './saving.ts';
import {
  leave,
  OTHER_SESSION,
  PASSWORD,
  pick,
  renderSettings,
  SettingsServer,
  selectLabelled,
  switchNamed,
  until,
  wait,
} from './testing.tsx';

/** The choice of a row of choices that reads `label`, and whether it is the one chosen. */
function chosen(label: string, root: ParentNode = document.body): boolean {
  return button(label, root).getAttribute('data-state') === 'on';
}

function on(name: string): boolean {
  return switchNamed(name).getAttribute('aria-checked') === 'true';
}

/** The row of the setting titled `title`: its control, its note, its Restore default. */
function row(title: string): HTMLElement {
  const heading = allByText(title).find(
    (each) => each.tagName === 'H3' || each.tagName === 'LABEL',
  );
  const found = heading?.closest<HTMLElement>('.p-4');
  if (found === null || found === undefined) throw new Error(`No setting is titled ${title}.`);
  return found;
}

/** The switch's row: the switch and its note. */
function switchRow(name: string): HTMLElement {
  const found = switchNamed(name).closest<HTMLElement>('.py-2');
  if (found === null) throw new Error(`No row holds ${name}.`);
  return found;
}

beforeEach(() => {
  viewport(1280);
  localStorage.clear();
  useAppStore.setState({ theme: 'dark' });
});
afterEach(cleanup);

describe('the settings document', () => {
  it('shows the saved values, and the defaults of what was never set', async () => {
    const server = new SettingsServer();
    server.settings = {
      theme: 'light',
      defaultTimeframe: '4h',
      magnet: 'weak',
      keepDrawing: false,
      alertPush: false,
      portfolioPrivacy: true,
    };
    await renderSettings('/settings/appearance', server);
    expect(chosen('Light', row('Theme'))).toBe(true);

    await click(byText('Charts'));
    await settle();
    expect(byLabel('Timeframe').value).toBe('4h');
    expect(selectLabelled('Chart type').value).toBe(SETTINGS_DEFAULTS.defaultChartType);
    expect(chosen('Weak')).toBe(true);
    expect(on('Keep drawing')).toBe(false);
    expect(chosen('Cross')).toBe(true);
    expect(on('Values tooltip on long press')).toBe(true);

    await click(byText('Notifications'));
    await settle();
    expect(on('Alert delivery')).toBe(true);
    expect(on('Sound')).toBe(true);
    expect(on('In-app banners')).toBe(true);
    expect(on('Push notifications')).toBe(false);

    await click(byText('Paper Trading'));
    await settle();
    expect(on('Fill sound')).toBe(true);

    await click(byText('Portfolio'));
    await settle();
    expect(on('Hide amounts')).toBe(true);
  });

  it('writes the one field a control changes, and keeps the answer', async () => {
    const { server, services } = await renderSettings('/settings/notifications');
    await click(switchNamed('Sound'));
    await settle();
    expect(server.patches).toEqual([{ alertSound: false }]);
    expect(services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)).toEqual({
      revision: 2,
      settings: { alertSound: false },
    });
    expect(on('Sound')).toBe(false);
    expect(hasText('Saved', switchRow('Sound'))).toBe(true);

    await click(byText('Charts'));
    await settle();
    await pick(selectLabelled('Chart type'), 'heikin_ashi');
    await settle();
    await click(button('Strong'));
    await settle();
    expect(server.patches.slice(1)).toEqual([
      { defaultChartType: 'heikin_ashi' },
      { magnet: 'strong' },
    ]);
    expect(services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)).toEqual({
      revision: 4,
      settings: { alertSound: false, defaultChartType: 'heikin_ashi', magnet: 'strong' },
    });
  });

  it('writes a typed value once, after the pause, and at once when the field is left', async () => {
    const { server, timers } = await renderSettings('/settings/charts');
    const field = byLabel('Timeframe');
    await type(field, '4');
    await type(field, '4h');
    await wait(timers, TEXT_PAUSE_MS - 1);
    expect(server.patches).toEqual([]);
    await type(field, '4h ');
    await wait(timers, TEXT_PAUSE_MS - 1);
    expect(server.patches, 'each keystroke starts the pause again').toEqual([]);
    await wait(timers, 1);
    expect(server.patches).toEqual([{ defaultTimeframe: '4h' }]);
    expect(hasText('4-hour candles')).toBe(true);
    await wait(timers, TEXT_PAUSE_MS * 4);
    expect(server.patches, 'once').toHaveLength(1);

    await type(field, '90m');
    await leave(field);
    await settle();
    expect(server.patches.at(-1)).toEqual({ defaultTimeframe: '90m' });
    await wait(timers, TEXT_PAUSE_MS * 2);
    expect(server.patches).toHaveLength(2);
  });

  it('says why typed text is no value, and writes nothing for it or for the saved value', async () => {
    const { server, timers } = await renderSettings('/settings/charts');
    const field = byLabel('Timeframe');
    await type(field, '4h');
    await type(field, '0h');
    expect(hasText("A timeframe can't be zero")).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await wait(timers, TEXT_PAUSE_MS * 2);
    expect(server.patches, 'the 4h typed before it is forgotten').toEqual([]);
    await type(field, '60m');
    await wait(timers, TEXT_PAUSE_MS * 2);
    expect(server.patches, '60m is the 1h already saved').toEqual([]);
  });

  it('writes a typed value at once when the page is left', async () => {
    const { server, router } = await renderSettings('/settings/charts');
    await type(byLabel('Timeframe'), '15m');
    await act(async () => {
      await router.navigate('/nowhere');
    });
    await settle();
    expect(server.patches).toEqual([{ defaultTimeframe: '15m' }]);
  });

  it('keeps the later document when answers come back out of order', async () => {
    const { server, services } = await renderSettings('/settings/charts');
    const cached = () => services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY);
    let first: () => void = () => undefined;
    server.writeSettings.held = new Promise<void>((resolve) => {
      first = resolve;
    });
    await click(button('Weak'));
    let second: () => void = () => undefined;
    server.writeSettings.held = new Promise<void>((resolve) => {
      second = resolve;
    });
    await click(button('Strong'));
    server.writeSettings.held = undefined;
    await click(switchNamed('Keep drawing'));
    await settle();
    expect(cached()).toEqual({ revision: 4, settings: { magnet: 'strong', keepDrawing: false } });

    await act(async () => first());
    await settle();
    expect(cached(), 'an older document is not kept').toEqual({
      revision: 4,
      settings: { magnet: 'strong', keepDrawing: false },
    });
    expect(chosen('Strong')).toBe(true);
    expect(hasText('Saving…', row('Magnet')), 'the later write is still out').toBe(true);
    await act(async () => second());
    await settle();
    expect(hasText('Saved', row('Magnet'))).toBe(true);
  });

  it('says nothing of an older write failing once a later one was saved', async () => {
    const { server } = await renderSettings('/settings/charts');
    let late: () => void = () => undefined;
    server.writeSettings.failure = 'internal_error';
    server.writeSettings.held = new Promise<void>((resolve) => {
      late = resolve;
    });
    await click(button('Weak'));
    server.writeSettings.failure = undefined;
    server.writeSettings.held = undefined;
    await click(button('Strong'));
    await settle();
    await act(async () => late());
    await settle();
    expect(chosen('Strong')).toBe(true);
    expect(hasText(/Not saved/, row('Magnet'))).toBe(false);
    expect(hasText('Saved', row('Magnet'))).toBe(true);
  });

  it('says a write failed beside its control, keeps the choice, and sends it again', async () => {
    const server = new SettingsServer();
    server.writeSettings.failure = 'storage_unavailable';
    await renderSettings('/settings/notifications', server);
    await click(switchNamed('In-app banners'));
    await settle();
    expect(on('In-app banners'), 'the choice stays').toBe(false);
    expect(
      hasText(/^Not saved\. Your data can’t be saved right now/, switchRow('In-app banners')),
    ).toBe(true);
    expect(hasText('Not saved', switchRow('Sound')), 'only beside its own control').toBe(false);

    server.writeSettings.failure = undefined;
    await click(button('Try again', switchRow('In-app banners')));
    await settle();
    expect(server.patches).toEqual([{ alertBanners: false }, { alertBanners: false }]);
    expect(hasText('Saved', switchRow('In-app banners'))).toBe(true);
    expect(server.settings).toEqual({ alertBanners: false });
  });

  it('says so when the connection is lost too', async () => {
    const server = new SettingsServer();
    const { services } = await renderSettings('/settings/charts', server);
    server.writeSettings.failure = 'offline';
    await click(button('Dot'));
    await settle();
    expect(chosen('Dot')).toBe(true);
    expect(hasText(/^Not saved\. The server can’t be reached/, row('Cursor'))).toBe(true);
    expect(
      services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)?.settings,
      'the cache holds only what the server answered',
    ).toEqual({});
  });

  it('puts a field back to its default with null', async () => {
    const server = new SettingsServer();
    server.settings = { magnet: 'strong', defaultTimeframe: '1D' };
    const { services } = await renderSettings('/settings/charts', server);
    expect(row('Cursor').textContent).not.toContain('Restore default');
    await click(button('Restore default', row('Magnet')));
    await settle();
    expect(server.patches).toEqual([{ magnet: null }]);
    expect(chosen('Off')).toBe(true);
    await click(button('Restore default', row('Timeframe')));
    await settle();
    expect(server.patches.at(-1)).toEqual({ defaultTimeframe: null });
    expect(byLabel('Timeframe').value).toBe('1h');
    expect(services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)?.settings).toEqual({});
    expect(hasText('Restore default'), 'nothing left to restore').toBe(false);
  });

  it('shows the theme at once, before the server answers, and keeps it on the device', async () => {
    const server = new SettingsServer();
    let release: () => void = () => undefined;
    await renderSettings('/settings/appearance', server);
    server.writeSettings.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(button('Light', row('Theme')));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('md.theme')).toBe('light');
    expect(hasText('Saving…')).toBe(true);
    await act(async () => release());
    await settle();
    expect(server.settings).toEqual({ theme: 'light' });
    server.writeSettings.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(button('Restore default', row('Theme')));
    expect(document.documentElement.dataset.theme, 'at once too').toBe(SETTINGS_DEFAULTS.theme);
    expect(localStorage.getItem('md.theme')).toBe(SETTINGS_DEFAULTS.theme);
    await act(async () => release());
    await settle();
    expect(server.patches.at(-1)).toEqual({ theme: null });
    expect(document.documentElement.dataset.theme).toBe(SETTINGS_DEFAULTS.theme);
  });

  it('lists VHS beside System, Light and Dark, and shows it at once', async () => {
    const server = new SettingsServer();
    await renderSettings('/settings/appearance', server);
    const choices = [...row('Theme').querySelectorAll('[role="radio"]')];
    expect(choices.map((choice) => choice.textContent)).toEqual(['System', 'Light', 'Dark', 'VHS']);
    await click(button('VHS', row('Theme')));
    expect(document.documentElement.dataset.theme).toBe('vhs');
    expect(localStorage.getItem('md.theme')).toBe('vhs');
    await settle();
    expect(server.settings).toEqual({ theme: 'vhs' });
    expect(chosen('VHS', row('Theme'))).toBe(true);
  });

  it('says it is loading the settings, and that they failed with a way to try again', async () => {
    const server = new SettingsServer();
    let release: () => void = () => undefined;
    server.readSettings.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.readSettings.failure = 'internal_error';
    await renderSettings('/settings/appearance', server, {
      ready: () => document.querySelector('[aria-label="Loading your settings"]') !== null,
    });
    await act(async () => release());
    await settle();
    expect(hasText('Your settings didn’t load')).toBe(true);
    server.readSettings.held = undefined;
    server.readSettings.failure = undefined;
    await click(button('Try again'));
    await settle();
    expect(chosen('Dark', row('Theme'))).toBe(true);
  });
});

describe('the page', () => {
  it('has a place in the navigation, and opens on its first section', async () => {
    const { router } = await renderSettings('/settings');
    const link = [...document.querySelectorAll('nav[aria-label="Main"] a')].find(
      (each) => each.textContent === 'Settings',
    );
    expect(link?.getAttribute('href')).toBe('/settings');
    expect(
      byText('Appearance', document.querySelector('nav[aria-label="Settings"]') ?? document)
        .closest('a')
        ?.getAttribute('aria-current'),
    ).toBe('page');
    expect(document.querySelector('h1')?.textContent).toBe('Appearance');
    expect(
      [...document.querySelectorAll('nav[aria-label="Settings"] a')].map(
        (each) => each.textContent,
      ),
    ).toEqual([
      'Appearance',
      'Charts',
      'Connectors',
      'Notifications',
      'Paper Trading',
      'Portfolio',
      'Account',
    ]);
    await click(byText('Account'));
    await settle();
    expect(router.state.location.pathname).toBe('/settings/account');
  });

  it('says a section does not exist', async () => {
    await renderSettings('/settings/nowhere', new SettingsServer(), {
      ready: () => hasText('There’s no such settings page'),
    });
    expect(byText('See every setting').getAttribute('href')).toBe('/settings');
  });

  it('on a phone, lists the sections, opens one and goes back', async () => {
    viewport(375, true, 'coarse');
    const { router } = await renderSettings('/settings');
    expect(document.querySelector('h1')?.textContent).toBe('Settings');
    await click(byText('Charts'));
    await settle();
    expect(router.state.location.pathname).toBe('/settings/charts');
    expect(document.querySelector('h1')?.textContent).toBe('Charts');
    expect(hasText('Appearance'), 'one section at a time').toBe(false);
    await click(byText('Settings', document.querySelector('main') ?? document));
    await settle();
    expect(router.state.location.pathname).toBe('/settings');
    expect(hasText('Appearance')).toBe(true);
  });
});

describe('the account', () => {
  it('lists the signed-in devices, this one marked, and signs another out', async () => {
    const { server } = await renderSettings('/settings/account');
    const devices = byText('Signed-in devices').closest('section') as HTMLElement;
    const mine = byText('Safari on iPhone', devices).closest('li') as HTMLElement;
    expect(hasText('This device', mine)).toBe(true);
    const other = byText('Edge on Windows', devices).closest('li') as HTMLElement;
    expect(hasText('This device', other)).toBe(false);
    await click(button('Sign Out', other));
    await settle();
    expect(server.calls).toContain(`DELETE /api/auth/sessions/${OTHER_SESSION.id}`);
    expect(hasText('Edge on Windows')).toBe(false);
    expect(hasText('Safari on iPhone')).toBe(true);
  });

  it('asks before signing this device out, then goes to sign in', async () => {
    const { server, router } = await renderSettings('/settings/account');
    const mine = byText('Safari on iPhone').closest('li') as HTMLElement;
    await click(button('Sign Out', mine));
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');
    if (dialog === null) throw new Error('No question was asked.');
    expect(hasText('Sign out of this device?', dialog)).toBe(true);
    expect(server.calls).not.toContain('DELETE /api/auth/sessions/session-1');
    await click(button('Sign Out', dialog));
    await until(() => router.state.location.pathname === '/login');
    expect(server.calls).toContain('DELETE /api/auth/sessions/session-1');
  });

  it('says the devices did not load, with a way to try again', async () => {
    const server = new SettingsServer();
    server.readSessions.failure = 'internal_error';
    await renderSettings('/settings/account', server);
    expect(hasText(/^The signed-in devices didn’t load\./)).toBe(true);
    server.readSessions.failure = undefined;
    await click(button('Try again'));
    await settle();
    expect(hasText('Safari on iPhone')).toBe(true);
  });

  it('changes the password, and refuses a wrong current one plainly', async () => {
    const { server } = await renderSettings('/settings/account');
    const form = byText('Password').closest('section') as HTMLElement;
    await type(byLabel('Current password', form), 'not the password');
    await type(byLabel('New password', form), 'a brand new passphrase');
    await type(byLabel('New password again', form), 'a brand new passphrase');
    await click(button('Change Password', form));
    await settle();
    expect(hasText('That’s not your current password.', form)).toBe(true);
    expect(server.password).toBe(PASSWORD);

    await type(byLabel('Current password', form), PASSWORD);
    expect(hasText('That’s not your current password.', form), 'typing clears it').toBe(false);
    await click(button('Change Password', form));
    await settle();
    expect(server.password).toBe('a brand new passphrase');
    expect(hasText('Password changed. Your other devices were signed out.', form)).toBe(true);
    expect(byLabel('Current password', form).value).toBe('');
    expect(hasText('Edge on Windows'), 'the list is read again').toBe(false);
  });

  it('checks a new password before it sends it', async () => {
    const { server } = await renderSettings('/settings/account');
    const form = byText('Password').closest('section') as HTMLElement;
    await type(byLabel('Current password', form), PASSWORD);
    await type(byLabel('New password', form), 'short');
    await type(byLabel('New password again', form), 'not the same');
    await click(button('Change Password', form));
    await settle();
    expect(hasText('Use at least 8 characters.', form)).toBe(true);
    expect(hasText('The passwords don’t match.', form)).toBe(true);
    expect(server.calls).not.toContain('POST /api/auth/password');
  });
});

describe('the time zone', () => {
  /** The rows of the time zone list, as they read. */
  function zones(): string[] {
    const list = document.querySelector('[aria-label="Time zones"]');
    return [...(list?.querySelectorAll('button') ?? [])].map((each) => each.textContent ?? '');
  }

  it('lists Local, UTC and every zone, finds one by its name, and saves the pick', async () => {
    const { server, services } = await renderSettings('/settings/appearance');
    expect(zones().slice(0, 2)).toEqual([expect.stringMatching(/^Local \(.+\)$/), 'UTC']);
    const local = [...row('Time zone').querySelectorAll('button')].find((each) =>
      each.textContent?.startsWith('Local'),
    );
    expect(local?.getAttribute('aria-pressed')).toBe('true');
    await type(byLabel('Search time zones'), 'kolk');
    expect(zones()).toEqual(['Asia/Kolkata']);
    await type(byLabel('Search time zones'), 'new york');
    expect(zones()).toEqual(['America/New York']);
    await click(button('America/New York'));
    await settle();
    expect(server.patches).toEqual([{ timeZone: 'America/New_York' }]);
    expect(
      services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)?.settings.timeZone,
    ).toBe('America/New_York');
    await type(byLabel('Search time zones'), 'mars');
    expect(hasText('No time zone is called that.')).toBe(true);
    await click(button('Restore default', row('Time zone')));
    await settle();
    expect(server.patches.at(-1)).toEqual({ timeZone: null });
  });

  it('keeps a saved zone this browser does not know, shown as UTC', async () => {
    const server = new SettingsServer();
    server.settings = { timeZone: 'Mars/Olympus_Mons' };
    await renderSettings('/settings/appearance', server);
    expect(zones()[2]).toBe('Mars/Olympus Monsshown as UTC');
  });
});

describe('the countdown', () => {
  it('is on by default, and its switch saves it off', async () => {
    const { server } = await renderSettings('/settings/charts');
    expect(on('Countdown to the candle’s close')).toBe(true);
    await click(switchNamed('Countdown to the candle’s close'));
    await settle();
    expect(server.patches).toEqual([{ barCountdown: false }]);
    expect(on('Countdown to the candle’s close')).toBe(false);
  });
});

describe('the chart titles', () => {
  it('are on by default, and their switch saves them off', async () => {
    const { server } = await renderSettings('/settings/charts');
    expect(on('Chart titles')).toBe(true);
    await click(switchNamed('Chart titles'));
    await settle();
    expect(server.patches).toEqual([{ chartTitles: false }]);
    expect(on('Chart titles')).toBe(false);
  });
});

describe('connectors', () => {
  it('lists every connector with status and toggles one off immediately without a Save button', async () => {
    const { server } = await renderSettings('/settings/connectors');
    expect(hasText('Binance Futures')).toBe(true);
    expect(hasText('Bybit Perps')).toBe(true);
    expect(hasText('Hyperliquid')).toBe(true);
    expect(hasText('Frankfurter')).toBe(true);
    expect(hasText('Polymarket')).toBe(true);
    expect(hasText('Kalshi')).toBe(true);

    expect(on('Binance Futures')).toBe(true);
    await click(switchNamed('Binance Futures'));
    await settle();
    expect(server.calls).toContain('PUT /api/market/providers/binance_futures');
    expect(on('Binance Futures')).toBe(false);
    expect(hasText('Off')).toBe(true);
  });

  it('saves, tests, and removes write-only Kalshi credentials without echoing secrets', async () => {
    const { server } = await renderSettings('/settings/connectors');
    const keyIdInput = byLabel('Kalshi Key ID');
    const pemInput = document.getElementById(
      [...document.querySelectorAll('label')].find(
        (l) => l.textContent?.trim() === 'Kalshi Private Key (PEM)',
      )?.htmlFor ?? '',
    ) as HTMLTextAreaElement;

    await type(keyIdInput, 'kalshi-key-1');
    const setTextarea = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    await act(async () => {
      setTextarea?.call(pemInput, '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----');
      pemInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      pemInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      pemInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await settle();

    expect(server.calls).toContain('PUT /api/market/provider-keys/kalshi');
    expect(keyIdInput.value).toBe('');
    expect(pemInput.value).toBe('');
    expect(hasText('Saved. Kalshi live WebSocket updates are now enabled.')).toBe(true);

    const testBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Test connection' && !b.disabled,
    );
    expect(testBtn).toBeDefined();
    await click(testBtn as HTMLButtonElement);
    await settle();
    expect(server.calls).toContain('POST /api/market/provider-keys/kalshi/test');
    expect(hasText('Connected to Kalshi.')).toBe(true);

    const removeBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove' && !b.disabled,
    );
    expect(removeBtn).toBeDefined();
    await click(removeBtn as HTMLButtonElement);
    await settle();
    expect(server.calls).toContain('DELETE /api/market/provider-keys/kalshi');
    expect(hasText('Removed. Kalshi returned to keyless REST polling.')).toBe(true);
  });
});
