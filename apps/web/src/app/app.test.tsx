// The app as a person meets it, over a fake server: first-run setup, signing in and its failures,
// coming back to the page that was asked for, a session that ends, signing out, the frame on a
// desktop, a tablet and a phone, the theme setting, and the banners.
import { Bell, ChartCandlestick, List, Settings, Wallet } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_KEY } from '../auth/session.ts';
import type { Feature } from './feature.ts';
import { SETTINGS_KEY } from './settings.ts';
import { rememberedMenuHidden, useAppStore } from './store.ts';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeServer,
  FakeTimers,
  FakeWebSocket,
  hasText,
  renderApp,
  settle,
  submit,
  type,
  viewport,
} from './testing.tsx';

const PASSWORD = 'a long test passphrase';

function page(id: string, label: string): Feature['routes'] {
  return [{ path: id, element: <h1>{label} page</h1> }];
}

const FEATURES: readonly Feature[] = [
  {
    id: 'chart',
    routes: page('chart', 'Chart'),
    nav: { to: '/chart', label: 'Chart', icon: ChartCandlestick, order: 10, phoneTab: true },
  },
  {
    id: 'watchlist',
    routes: page('watchlist', 'Watchlist'),
    nav: { to: '/watchlist', label: 'Watchlist', icon: List, order: 20, phoneTab: true },
  },
  {
    id: 'alerts',
    routes: page('alerts', 'Alerts'),
    nav: { to: '/alerts', label: 'Alerts', icon: Bell, order: 30, phoneTab: true },
  },
  {
    id: 'paper',
    routes: page('paper', 'Paper'),
    nav: { to: '/paper', label: 'Paper', icon: Wallet, order: 40, phoneTab: true },
  },
  {
    id: 'settings',
    routes: page('settings', 'Settings'),
    nav: { to: '/settings', label: 'Settings', icon: Settings, order: 50 },
  },
];

function signedInServer(): FakeServer {
  const server = new FakeServer();
  server.password = PASSWORD;
  server.signedIn = true;
  return server;
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  sessionStorage.clear();
});
afterEach(cleanup);

describe('first run', () => {
  it('sends a first visit to setup, checks the password there, and signs in with it', async () => {
    const server = new FakeServer();
    const app = renderApp({ server, features: FEATURES });
    await settle();
    expect(app.router.state.location.pathname).toBe('/setup');
    expect(hasText('Set a password')).toBe(true);
    expect(hasText('At least 8 characters. Spaces are fine.')).toBe(true);

    await type(byLabel('Password'), 'short');
    await type(byLabel('Password again'), 'short');
    await submit(byLabel('Password'));
    expect(hasText('Use at least 8 characters.'), 'too short, said in its field').toBe(true);
    expect(
      server.calls.filter((call) => call === 'POST /api/auth/setup'),
      'nothing sent',
    ).toEqual([]);

    await type(byLabel('Password'), PASSWORD);
    await type(byLabel('Password again'), `${PASSWORD}!`);
    await submit(byLabel('Password'));
    expect(hasText('The passwords don’t match.')).toBe(true);

    await type(byLabel('Password again'), PASSWORD);
    await submit(byLabel('Password'));
    await settle();
    expect(server.password).toBe(PASSWORD);
    expect(app.router.state.location.pathname, 'home opens the first page').toBe('/chart');
    expect(hasText('Chart page')).toBe(true);
  });

  it('asks for the setup code on a device that is not the server, and says a wrong one', async () => {
    const server = new FakeServer();
    server.setupCode = 'ABCD-EFGH-JKMN';
    const app = renderApp({ server, features: FEATURES });
    await settle();
    expect(app.router.state.location.pathname).toBe('/setup');
    expect(hasText(/docker compose logs app/), 'says where it is').toBe(true);

    await type(byLabel('Setup code'), 'AAAA-AAAA-AAAA');
    await type(byLabel('Password'), PASSWORD);
    await type(byLabel('Password again'), PASSWORD);
    await submit(byLabel('Password'));
    await settle();
    expect(hasText('Wrong setup code')).toBe(true);
    expect(server.password, 'not set').toBeNull();

    await type(byLabel('Setup code'), 'ABCD-EFGH-JKMN');
    expect(hasText('Wrong setup code'), 'gone once it is typed again').toBe(false);
    await submit(byLabel('Password'));
    await settle();
    expect(server.password).toBe(PASSWORD);
    expect(app.router.state.location.pathname).toBe('/chart');
  });

  it('asks for the setup code once the server does, and for none before', async () => {
    const server = new FakeServer();
    server.setupCode = 'ABCD-EFGH-JKMN';
    server.tellsCode = false;
    renderApp({ server, features: FEATURES });
    await settle();
    expect(hasText('Setup code')).toBe(false);
    await type(byLabel('Password'), PASSWORD);
    await type(byLabel('Password again'), PASSWORD);
    await submit(byLabel('Password'));
    await settle();
    expect(hasText('Setup code')).toBe(true);
    expect(hasText('Wrong setup code')).toBe(true);
  });

  it('sends sign-in away to setup while no password is set, and setup away once one is', async () => {
    const server = new FakeServer();
    const first = renderApp({ server, path: '/login' });
    await settle();
    expect(first.router.state.location.pathname).toBe('/setup');
    first.unmount();
    server.password = PASSWORD;
    const later = renderApp({ server, path: '/setup' });
    await settle();
    expect(later.router.state.location.pathname).toBe('/login');
  });
});

describe('signing in', () => {
  it('says a wrong password, and goes back to the page that was asked for', async () => {
    const server = new FakeServer();
    server.password = PASSWORD;
    const app = renderApp({ server, path: '/alerts', features: FEATURES });
    await settle();
    expect(app.router.state.location.pathname).toBe('/login');
    expect(app.router.state.location.search).toBe('?next=%2Falerts');
    expect(button('Sign in').disabled, 'nothing typed').toBe(true);

    await type(byLabel('Password'), 'not it at all');
    await submit(byLabel('Password'));
    await settle();
    expect(hasText('That password isn’t right.')).toBe(true);
    expect(byLabel('Password').getAttribute('aria-invalid')).toBe('true');
    // Typing again clears it.
    await type(byLabel('Password'), PASSWORD);
    expect(hasText('That password isn’t right.')).toBe(false);

    await submit(byLabel('Password'));
    await settle();
    expect(app.router.state.location.pathname).toBe('/alerts');
    expect(hasText('Alerts page')).toBe(true);
  });

  it('lets someone already signed in go straight on', async () => {
    const app = renderApp({
      server: signedInServer(),
      path: '/login?next=%2Falerts',
      features: FEATURES,
    });
    await settle();
    expect(app.router.state.location.pathname).toBe('/alerts');
    expect(hasText('Alerts page')).toBe(true);
  });

  it('goes to setup when the server lost its password after the page opened', async () => {
    const server = new FakeServer();
    server.password = PASSWORD;
    const app = renderApp({ server, path: '/login' });
    await settle();
    // The data folder was reset meanwhile: the server answers that setup is to do.
    server.password = null;
    await type(byLabel('Password'), PASSWORD);
    await submit(byLabel('Password'));
    await settle();
    expect(app.router.state.location.pathname).toBe('/setup');
  });

  it('says how long to wait after too many tries', async () => {
    const server = new FakeServer();
    server.password = PASSWORD;
    server.limit = 0;
    renderApp({ server, path: '/login' });
    await settle();
    await type(byLabel('Password'), 'anything at all');
    await submit(byLabel('Password'));
    await settle();
    expect(hasText('Too many tries. Try again in 30 seconds.')).toBe(true);
  });

  it('says the server cannot be reached', async () => {
    const server = new FakeServer();
    server.password = PASSWORD;
    const app = renderApp({ server, path: '/login' });
    await settle();
    server.offline = true;
    await type(byLabel('Password'), PASSWORD);
    await submit(byLabel('Password'));
    await settle();
    expect(hasText(/can’t be reached/)).toBe(true);
    expect(app.router.state.location.pathname).toBe('/login');
  });

  it('shows the error page when the server is out of reach at the start, with a way to try again', async () => {
    const server = signedInServer();
    server.offline = true;
    renderApp({ server, path: '/chart', features: FEATURES });
    await settle();
    expect(hasText('The server can’t be reached')).toBe(true);
    expect(button('Try again')).toBeDefined();
  });
});

describe('the session', () => {
  it('goes to sign in when the server says the session ended, and when the socket says so', async () => {
    const server = signedInServer();
    const app = renderApp({ server, path: '/watchlist', features: FEATURES });
    await settle();
    expect(hasText('Watchlist page')).toBe(true);
    const socket = FakeWebSocket.last();
    socket.open();
    // The session was revoked from another device: the server closes the socket.
    server.signedIn = false;
    socket.closeWith(4401);
    await settle();
    expect(app.router.state.location.pathname).toBe('/login');
    expect(app.router.state.location.search).toBe('?next=%2Fwatchlist');
  });

  it('signs out: the server ends the session and nothing of it stays', async () => {
    const server = signedInServer();
    const app = renderApp({ server, path: '/chart', features: FEATURES });
    await settle();
    await click(button('Sign out'));
    await settle();
    expect(server.calls).toContain('POST /api/auth/logout');
    expect(server.signedIn).toBe(false);
    expect(app.router.state.location.pathname).toBe('/login');
    const { queryClient } = app.services;
    expect(
      queryClient.getQueryData(SETTINGS_KEY),
      'nothing of the session is left',
    ).toBeUndefined();
    expect(queryClient.getQueryData(SESSION_KEY)).toBeUndefined();
  });
});

describe('the frame', () => {
  it('on a desktop: a sidebar of every page, the current one picked out', async () => {
    renderApp({ server: signedInServer(), path: '/watchlist', features: FEATURES });
    await settle();
    const nav = document.querySelector('nav[aria-label="Main"]');
    if (nav === null) throw new Error('no navigation');
    expect([...nav.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
      'Chart',
      'Watchlist',
      'Alerts',
      'Paper',
      'Settings',
    ]);
    expect(byText('Watchlist', nav).closest('a')?.getAttribute('aria-current')).toBe('page');
    expect(hasText('Live Market Charts')).toBe(true);
    expect(hasText('More'), 'no tab bar').toBe(false);
  });

  it('on a tablet: the same pages on a rail', async () => {
    viewport(800);
    renderApp({ server: signedInServer(), path: '/chart', features: FEATURES });
    await settle();
    const nav = document.querySelector('nav[aria-label="Main"]');
    expect(nav?.querySelectorAll('a')).toHaveLength(5);
    expect(hasText('Live Market Charts'), 'no sidebar heading').toBe(false);
  });

  it('on a desktop: the sidebar folds to the rail and back, keeps the focus, and is remembered', async () => {
    renderApp({ server: signedInServer(), path: '/chart', features: FEATURES });
    await settle();
    const nav = () => document.querySelector('nav[aria-label="Main"]');
    try {
      await click(button('Hide the menu'));
      expect(hasText('Live Market Charts'), 'the rail').toBe(false);
      expect(nav()?.querySelectorAll('a'), 'every page still there').toHaveLength(5);
      expect(hasText('Sign out')).toBe(true);
      expect(document.activeElement).toBe(button('Show the menu'));
      expect(rememberedMenuHidden(localStorage)).toBe(true);
      await click(button('Show the menu'));
      expect(hasText('Live Market Charts')).toBe(true);
      expect(document.activeElement).toBe(button('Hide the menu'));
      expect(rememberedMenuHidden(localStorage)).toBe(false);
    } finally {
      useAppStore.getState().setMenuHidden(false);
    }
  });

  it('hides no sidebar that holds an app’s own panel, and a tablet’s rail has no such button', async () => {
    useAppStore.getState().setMenuHidden(true);
    try {
      const labels = () =>
        [...document.querySelectorAll('button')].map((each) => each.getAttribute('aria-label'));
      const app = renderApp({
        server: signedInServer(),
        path: '/chart',
        features: FEATURES,
        extensions: { sidebarPanel: () => <p>Rooms here</p> },
      });
      await settle();
      expect(hasText('Rooms here')).toBe(true);
      expect(labels()).not.toContain('Hide the menu');
      expect(labels()).not.toContain('Show the menu');
      app.unmount();
      viewport(800);
      renderApp({ server: signedInServer(), path: '/chart', features: FEATURES });
      await settle();
      expect(labels()).not.toContain('Show the menu');
    } finally {
      useAppStore.getState().setMenuHidden(false);
    }
  });

  it('on a phone: four tabs, and More with the rest and signing out', async () => {
    viewport(390);
    const app = renderApp({ server: signedInServer(), path: '/chart', features: FEATURES });
    await settle();
    const nav = document.querySelector('nav[aria-label="Main"]');
    expect([...(nav?.querySelectorAll('a') ?? [])].map((link) => link.textContent)).toEqual([
      'Chart',
      'Watchlist',
      'Alerts',
      'Paper',
    ]);
    await click(button('More'));
    await settle();
    const sheet = document.querySelector('[role="dialog"]');
    if (sheet === null) throw new Error('More did not open');
    expect(hasText('Settings', sheet)).toBe(true);
    expect(hasText('Sign out', sheet)).toBe(true);
    await click(byText('Settings', sheet));
    await settle();
    expect(app.router.state.location.pathname).toBe('/settings');
    expect(document.querySelector('[role="dialog"]'), 'the sheet closes').toBeNull();
  });

  it('with no feature installed yet, says so', async () => {
    renderApp({ server: signedInServer(), path: '/' });
    await settle();
    expect(hasText('Nothing to open yet')).toBe(true);
  });

  it('says a page does not exist', async () => {
    renderApp({ server: signedInServer(), path: '/nowhere', features: FEATURES });
    await settle();
    expect(hasText('There’s no page here')).toBe(true);
  });

  it('shows the theme the setting asks for', async () => {
    const server = signedInServer();
    server.settings = { theme: 'light' };
    renderApp({ server, path: '/chart', features: FEATURES });
    await settle();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('md.theme')).toBe('light');
  });

  it('says when the connection is lost a while, not for a quick reconnect', async () => {
    const timers = new FakeTimers();
    renderApp({ server: signedInServer(), path: '/chart', features: FEATURES, timers });
    await settle();
    const socket = FakeWebSocket.last();
    socket.open();
    socket.closeWith(1006);
    await settle();
    expect(hasText(/Reconnecting/)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    await settle();
    expect(hasText('The connection to the server was lost. Reconnecting…')).toBe(true);
    timers.advance(1_000);
    FakeWebSocket.last().open();
    await settle();
    expect(hasText(/Reconnecting/)).toBe(false);
  });

  it('mounts what a feature runs in the background', async () => {
    const listener: Feature = { id: 'listener', mount: () => <p>listening</p> };
    renderApp({ server: signedInServer(), path: '/chart', features: [...FEATURES, listener] });
    await settle();
    expect(hasText('listening')).toBe(true);
  });
});

describe('the HTTPS banner', () => {
  it('shows over plain HTTP, and once put away stays away for the visit', async () => {
    Object.defineProperty(globalThis, 'isSecureContext', { value: false, configurable: true });
    try {
      const server = new FakeServer();
      server.password = PASSWORD;
      const first = renderApp({ server, path: '/login' });
      await settle();
      expect(hasText(/isn’t on HTTPS/)).toBe(true);
      await click(button('Dismiss'));
      expect(hasText(/isn’t on HTTPS/)).toBe(false);
      first.unmount();
      renderApp({ server, path: '/login' });
      await settle();
      expect(hasText(/isn’t on HTTPS/)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
    }
  });
});
