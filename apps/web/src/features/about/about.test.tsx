// The About page and its feature entry: section order, source archive download link, external
// link security attributes, navigation placement, and lazy route loading through the shell.
import { Bell, ChartCandlestick, List, Settings } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Feature, navLabel } from '../../app/feature.ts';
import { readFeatures } from '../../app/features.ts';
import { navEntries, phoneTabs } from '../../app/nav.ts';
import {
  button,
  byText,
  cleanup,
  click,
  FakeServer,
  FakeWebSocket,
  hasText,
  render,
  renderApp,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { en } from '../../i18n/index.ts';
import { AboutPage } from './AboutPage.tsx';
import { feature as aboutFeature } from './feature.tsx';

function signedInServer(): FakeServer {
  const server = new FakeServer();
  server.password = 'a long test passphrase';
  server.signedIn = true;
  return server;
}

function precedes(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
});
afterEach(cleanup);

describe('AboutPage', () => {
  it('shows the sections in order: Live Market Charts, Source, Third-party software, and non-affiliation', () => {
    render(<AboutPage />);

    const title = byText('Live Market Charts');
    const sourceHeading = byText('Source');
    const thirdPartyHeading = byText('Third-party software');
    const disclaimer = byText(
      'Live Market Charts is not affiliated with TradingView, LuxAlgo or DegenView.',
    );

    expect(title.tagName).toBe('H1');
    expect(sourceHeading.tagName).toBe('H2');
    expect(thirdPartyHeading.tagName).toBe('H2');
    expect(precedes(title, sourceHeading)).toBe(true);
    expect(precedes(sourceHeading, thirdPartyHeading)).toBe(true);
    expect(precedes(thirdPartyHeading, disclaimer)).toBe(true);

    expect(hasText(/GNU General Public License v3\.0 only/)).toBe(true);
    expect(hasText(/complete source of this build.*AGPL/i)).toBe(true);
    expect(hasText('PineTS')).toBe(true);
    expect(hasText(/PineTS 0\.14\.0 with our changes/)).toBe(true);
    expect(hasText(/AGPL-3\.0-only/)).toBe(true);
    expect(hasText('Inter')).toBe(true);
    expect(hasText(/SIL Open Font License 1\.1/)).toBe(true);
    expect(hasText('DegenView')).toBe(true);
    // What DegenView's part in the bundled indicators is (docs/indicators.md).
    expect(hasText(/indicators are this project’s own Pine/)).toBe(true);
    expect(hasText(/keep the names, settings and defaults of DegenView’s scripts/)).toBe(true);
  });

  it('links "Download the source" to /source.tgz as a local download', () => {
    render(<AboutPage />);

    const link = byText('Download the source').closest('a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('/source.tgz');
    expect(link?.hasAttribute('download')).toBe(true);
    expect(link?.getAttribute('target')).toBeNull();
  });

  it('opens every external link in a new tab with rel="noreferrer"', () => {
    render(<AboutPage />);

    const links = [...document.querySelectorAll<HTMLAnchorElement>('a')];
    const external = links.filter((link) => {
      const href = link.getAttribute('href') ?? '';
      return href.startsWith('http://') || href.startsWith('https://');
    });

    const hrefs = new Set(external.map((link) => link.getAttribute('href')));
    expect(hrefs.has('https://www.gnu.org/licenses/gpl-3.0.html')).toBe(true);
    expect(hrefs.has('https://www.gnu.org/licenses/agpl-3.0.html')).toBe(true);
    expect(hrefs.has('https://github.com/jfariasf87/PineTS/tree/v0.14.0-md.3')).toBe(true);
    expect(hrefs.has('https://github.com/LuxAlgo/PineTS/tree/v0.14.0')).toBe(true);
    expect(hrefs.has('https://github.com/degenview/degenview')).toBe(true);

    for (const link of external) {
      expect(link.getAttribute('target'), link.href).toBe('_blank');
      const relTokens = (link.getAttribute('rel') ?? '').split(/\s+/);
      expect(relTokens, link.href).toContain('noreferrer');
    }
  });
});

describe('about feature', () => {
  const otherFeatures: readonly Feature[] = [
    {
      id: 'chart',
      routes: [{ path: 'chart', element: <h1>Chart</h1> }],
      nav: { to: '/chart', label: 'Chart', icon: ChartCandlestick, order: 10, phoneTab: true },
    },
    {
      id: 'watchlist',
      routes: [{ path: 'watchlist', element: <h1>Watchlist</h1> }],
      nav: { to: '/watchlist', label: 'Watchlist', icon: List, order: 20, phoneTab: true },
    },
    {
      id: 'alerts',
      routes: [{ path: 'alerts', element: <h1>Alerts</h1> }],
      nav: { to: '/alerts', label: 'Alerts', icon: Bell, order: 30, phoneTab: true },
    },
    {
      id: 'settings',
      routes: [{ path: 'settings', element: <h1>Settings</h1> }],
      nav: { to: '/settings', label: 'Settings', icon: Settings, order: 50, phoneTab: true },
    },
  ];

  it('registers route /about with navigation entry About, last in order and not a phone tab', () => {
    const checked = readFeatures({ '../features/about/feature.tsx': { feature: aboutFeature } });
    expect(checked).toHaveLength(1);
    expect(aboutFeature.nav?.to).toBe('/about');
    expect(aboutFeature.nav === undefined ? undefined : navLabel(aboutFeature.nav, en)).toBe(
      'About',
    );
    expect(aboutFeature.nav?.icon).toBeDefined();
    expect(aboutFeature.nav?.phoneTab).toBe(false);

    const entries = navEntries([...otherFeatures, aboutFeature]);
    const last = entries.at(-1);
    expect(last === undefined ? undefined : navLabel(last, en)).toBe('About');

    const { tabs, more } = phoneTabs(entries);
    expect(tabs.some((entry) => navLabel(entry, en) === 'About')).toBe(false);
    expect(more.map((entry) => navLabel(entry, en))).toEqual(['About']);
  });

  it('loads the About page via the shell navigation on desktop and under More on a phone', async () => {
    const desktop = renderApp({
      server: signedInServer(),
      path: '/chart',
      features: [...otherFeatures, aboutFeature],
    });
    await settle();
    await click(byText('About'));
    await settle();
    expect(desktop.router.state.location.pathname).toBe('/about');
    expect(hasText('Download the source')).toBe(true);
    desktop.unmount();

    viewport(390);
    const phone = renderApp({
      server: signedInServer(),
      path: '/chart',
      features: [...otherFeatures, aboutFeature],
    });
    await settle();
    await click(button('More'));
    await settle();
    const sheet = document.querySelector('[role="dialog"]');
    if (sheet === null) throw new Error('More sheet did not open');
    await click(byText('About', sheet));
    await settle();
    expect(phone.router.state.location.pathname).toBe('/about');
    expect(hasText('Download the source')).toBe(true);
  });
});
