// The theme picker at the bottom of the frame: three icons, the shown theme marked (and the
// device's while the setting is System), chosen by a tap or the keyboard, shown at once and saved,
// a failed save said with Try again, in the sidebar, on the rail and in the phone's More sheet, in
// the page's language.
import type { SettingsDocument } from '@md/protocol/settings';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsServer, until } from '../features/settings/testing.tsx';
import type { Services } from './services.tsx';
import { SETTINGS_KEY } from './settings.ts';
import { useAppStore } from './store.ts';
import { button, cleanup, click, renderApp, settle, viewport } from './testing.tsx';

/** The picker's choices, in order, as their radios. */
function choices(root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]')];
}

/** What each choice is named (an icon has no text), and which is marked. */
function marks(root?: ParentNode): string[] {
  return choices(root).map(
    (choice) =>
      `${choice.getAttribute('aria-label')}${choice.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`,
  );
}

function choice(name: string): HTMLElement {
  const found = choices().find((each) => each.getAttribute('aria-label') === name);
  if (found === undefined) throw new Error(`No theme is named ${name}.`);
  return found;
}

/** Whether `element` holds lucide's icon `name`. */
function holds(element: Element | null | undefined, name: string): boolean {
  return element?.querySelector(`svg.lucide-${name}`) != null;
}

/** The theme the settings query holds: what the server answered last. */
function savedTheme(services: Services): string | undefined {
  return services.queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY)?.settings.theme;
}

async function press(target: HTMLElement, key: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await settle();
}

async function framed(server = new SettingsServer()) {
  const app = renderApp({ server, path: '/' });
  await settle();
  return { ...app, server };
}

beforeEach(() => {
  viewport(1280);
  localStorage.clear();
  useAppStore.setState({ theme: 'dark', language: 'en' });
});
afterEach(cleanup);

describe('the theme picker', () => {
  it('shows Dark, Light and VHS at the sidebar’s foot, the shown one marked', async () => {
    const server = new SettingsServer();
    server.settings = { theme: 'light' };
    await framed(server);
    const nav = document.querySelector('nav');
    expect(nav?.lastElementChild?.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(marks()).toEqual(['Dark', 'Light ✓', 'VHS']);
    const group = document.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Theme');
  });

  it('is just icons: a moon, a sun and a cassette, each named in its tooltip', async () => {
    await framed();
    expect(holds(choice('Dark'), 'moon')).toBe(true);
    expect(holds(choice('Light'), 'sun')).toBe(true);
    expect(holds(choice('VHS'), 'cassette-tape')).toBe(true);
    expect(choices().map((each) => each.getAttribute('title'))).toEqual(['Dark', 'Light', 'VHS']);
    // No words beside them, and no heading above them: the switch is three icons.
    expect(choices().map((each) => each.textContent)).toEqual(['', '', '']);
    expect(document.querySelector('nav')?.querySelector('h2')).toBeNull();
  });

  it('shows a choice at once and saves it, as every setting is', async () => {
    const { server, services } = await framed();
    await click(choice('VHS'));
    expect(document.documentElement.dataset.theme).toBe('vhs');
    expect(localStorage.getItem('md.theme')).toBe('vhs');
    expect(marks()).toEqual(['Dark', 'Light', 'VHS ✓']);
    await settle();
    expect(server.patches).toEqual([{ theme: 'vhs' }]);
    expect(savedTheme(services)).toBe('vhs');
    await click(choice('VHS'));
    await settle();
    expect(server.patches, 'the shown one again writes nothing').toHaveLength(1);
  });

  it('marks the device’s theme while the setting is System, and choosing it sets it', async () => {
    viewport(1280, false);
    const server = new SettingsServer();
    server.settings = { theme: 'system' };
    await framed(server);
    expect(marks()).toEqual(['Dark', 'Light ✓', 'VHS']);
    const sign = document.getElementById(choice('Light').getAttribute('aria-describedby') ?? '');
    expect(sign?.textContent).toBe('Follows your device');
    expect(choice('Dark').hasAttribute('aria-describedby')).toBe(false);
    expect(holds(sign, 'monitor'), 'the device’s sign').toBe(true);
    await click(choice('Light'));
    await settle();
    expect(server.patches).toEqual([{ theme: 'light' }]);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(choice('Light').hasAttribute('aria-describedby')).toBe(false);
    expect(document.body.textContent).not.toContain('Follows your device');
  });

  it('moves through the themes with the arrow keys, choosing as it goes', async () => {
    const { server } = await framed();
    const group = document.querySelector<HTMLElement>('[role="radiogroup"]');
    expect(group?.tabIndex, 'the group is one stop of the Tab key').toBe(0);
    act(() => group?.focus());
    expect(document.activeElement, 'on its marked theme').toBe(choice('Dark'));
    await press(choice('Dark'), 'ArrowRight');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.activeElement).toBe(choice('Light'));
    await press(choice('Light'), 'ArrowRight');
    expect(document.documentElement.dataset.theme).toBe('vhs');
    await press(choice('VHS'), 'ArrowLeft');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(server.patches.map((patch) => patch.theme)).toEqual(['light', 'vhs', 'light']);
  });

  it('says a save failed, keeps the choice shown, and sends it again on Try again', async () => {
    const server = new SettingsServer();
    server.writeSettings.failure = 'offline';
    await framed(server);
    await click(choice('VHS'));
    await settle();
    expect(document.documentElement.dataset.theme, 'the choice stays shown').toBe('vhs');
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/^Not saved/);
    server.writeSettings.failure = undefined;
    await click(button('Try again'));
    await settle();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(server.settings).toEqual({ theme: 'vhs' });
  });

  it('keeps the latest of quick choices, answered one after the other', async () => {
    const server = new SettingsServer();
    const { services } = await framed(server);
    /** Holds the next write's answer until the function returned is called. */
    const holdNext = () => {
      let release: () => void = () => undefined;
      server.writeSettings.held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => act(async () => release());
    };
    const answerLight = holdNext();
    await click(choice('Light'));
    const answerVhs = holdNext();
    await click(choice('VHS'));
    const shown: (string | undefined)[] = [];
    const watch = new MutationObserver(() => shown.push(document.documentElement.dataset.theme));
    watch.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    await answerLight();
    await settle();
    expect(document.documentElement.dataset.theme, 'Light’s answer, VHS on its way').toBe('vhs');
    await answerVhs();
    await settle();
    watch.disconnect();
    expect(shown, 'never back to Light on the way').not.toContain('light');
    expect(document.documentElement.dataset.theme).toBe('vhs');
    expect(savedTheme(services)).toBe('vhs');
  });

  it('never shows an earlier choice’s failure once a later one is saved', async () => {
    const server = new SettingsServer();
    let release: () => void = () => undefined;
    const { services } = await framed(server);
    server.writeSettings.failure = 'offline';
    server.writeSettings.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(choice('Light'));
    server.writeSettings.failure = undefined;
    server.writeSettings.held = undefined;
    await click(choice('VHS'));
    await settle();
    await act(async () => release());
    await settle();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(savedTheme(services)).toBe('vhs');
  });

  it('leaves a later document in the cache, written elsewhere meanwhile', async () => {
    const server = new SettingsServer();
    let release: () => void = () => undefined;
    server.writeSettings.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { services } = await framed(server);
    await click(choice('VHS'));
    const later: SettingsDocument = { revision: 40, settings: { theme: 'light' } };
    act(() => services.queryClient.setQueryData(SETTINGS_KEY, later));
    await act(async () => release());
    await settle();
    expect(services.queryClient.getQueryData(SETTINGS_KEY)).toEqual(later);
  });

  it('opens from the tablet’s rail, the current theme’s icon', async () => {
    viewport(800);
    await framed();
    expect(choices()).toEqual([]);
    const opener = button('Theme: Dark');
    expect(opener.textContent).toBe('');
    expect(holds(opener, 'moon')).toBe(true);
    await click(opener);
    await settle();
    expect(marks()).toEqual(['Dark ✓', 'Light', 'VHS']);
    await click(choice('VHS'));
    await settle();
    expect(document.documentElement.dataset.theme).toBe('vhs');
    expect(holds(button('Theme: VHS'), 'cassette-tape')).toBe(true);
    expect(
      document
        .querySelector('[data-radix-popper-content-wrapper] [data-side]')
        ?.getAttribute('data-side'),
    ).toBe('right');
  });

  it('opens beside the rail on its other side in a right-to-left page', async () => {
    viewport(800);
    const server = new SettingsServer();
    server.settings = { language: 'ar' };
    await framed(server);
    await until(() => document.documentElement.dir === 'rtl');
    await click(button('السمة: داكن'));
    await settle();
    expect(
      document
        .querySelector('[data-radix-popper-content-wrapper] [data-side]')
        ?.getAttribute('data-side'),
    ).toBe('left');
    expect(marks()).toEqual(['داكن ✓', 'فاتح', 'VHS']);
  });

  it('is at the foot of the phone’s More sheet', async () => {
    viewport(390);
    await framed();
    expect(choices()).toEqual([]);
    await click(button('More'));
    await settle();
    const sheet = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(sheet?.lastElementChild?.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(marks(sheet ?? undefined)).toEqual(['Dark ✓', 'Light', 'VHS']);
  });

  it('names the themes in the page’s language, VHS as it is everywhere', async () => {
    const server = new SettingsServer();
    server.settings = { language: 'es' };
    await framed(server);
    // The Spanish catalog arrives by a dynamic import: on a busy machine, a while after the page.
    await until(() => document.documentElement.lang === 'es');
    expect(marks()).toEqual(['Oscuro ✓', 'Claro', 'VHS']);
    expect(choice('Claro').getAttribute('title')).toBe('Claro');
    expect(document.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Tema');
  });
});
