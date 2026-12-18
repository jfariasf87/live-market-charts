// Tests of the app on a phone and a tablet: which tools a toolbar sends to its More menu, the bar
// measured at a tablet's width and a desktop's, the chart toolbar on a phone (the tools that do not
// fit are reached from More, a plain action puts the menu away, a tool's own menu opens from it),
// and every page of the navigation opening on a phone with a finger for a pointer.
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appFeatures } from '../app/features.ts';
import { navEntries } from '../app/nav.ts';
import {
  button,
  cleanup,
  click,
  FakeServer,
  hasText,
  render,
  renderApp,
  settle,
  viewport,
} from '../app/testing.tsx';
import { ToolbarButton } from '../features/chart/controls.tsx';
import { openMenu, renderChart } from '../features/chart/testing.tsx';
import { usePaperUi } from '../features/paper/store.ts';
import { type BarSpacing, type MeasuredTool, overflowing, rowWidth } from './fit.ts';
import { FittedToolbar, type Tool } from './Toolbar.tsx';

const SPACING: BarSpacing = { gap: 4, separator: 9, more: 44 };

function tool(id: string, width: number, rank: number | 'pinned', group = 'a'): MeasuredTool {
  return { id, width, rank, group };
}

beforeEach(() => {
  viewport(1280);
  usePaperUi.setState({ panelOpen: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('what goes to the More menu', () => {
  it('measures a row with its gaps and a hairline between groups', () => {
    expect(rowWidth([], SPACING)).toBe(0);
    expect(rowWidth([tool('a', 40, 1), tool('b', 30, 1)], SPACING)).toBe(74);
    expect(rowWidth([tool('a', 40, 1), tool('b', 30, 1, 'other')], SPACING)).toBe(
      40 + 4 + 9 + 4 + 30,
    );
  });

  it('sends nothing while everything fits, to the pixel', () => {
    const tools = [tool('a', 100, 'pinned'), tool('b', 50, 2), tool('c', 50, 1)];
    expect([...overflowing(tools, 208, SPACING)]).toEqual([]);
  });

  it('sends the highest rank first, and of equal ranks the one further right', () => {
    const tools = [
      tool('market', 100, 'pinned'),
      tool('b', 50, 3),
      tool('c', 50, 1),
      tool('d', 50, 3),
    ];
    expect([...overflowing(tools, 260, SPACING)]).toEqual(['d']);
    expect([...overflowing(tools, 202, SPACING)]).toEqual(['d', 'b']);
    expect([...overflowing(tools, 201, SPACING)]).toEqual(['d', 'b', 'c']);
  });

  it('keeps room for the More button, and never sends a pinned tool', () => {
    const tools = [tool('market', 100, 'pinned'), tool('b', 50, 1), tool('c', 50, 2)];
    // Without c the row is 154 wide; with the More button 202.
    expect([...overflowing(tools, 201, SPACING)]).toEqual(['c', 'b']);
    expect([...overflowing(tools, 202, SPACING)]).toEqual(['c']);
    expect([...overflowing(tools, 10, SPACING)]).toEqual(['c', 'b']);
  });

  it('counts the hairlines a tool takes with it', () => {
    const tools = [tool('a', 100, 'pinned', 'one'), tool('b', 50, 1, 'two')];
    expect([...overflowing(tools, 167, SPACING)]).toEqual([]);
    expect([...overflowing(tools, 166, SPACING)]).toEqual(['b']);
  });
});

/** Gives the bar `width` pixels and every tool 60, as a browser's layout would. */
function layOut(width: { current: number }): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute('role') === 'toolbar' ? width.current : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const wide = this.hasAttribute('data-tool') || this.hasAttribute('data-more') ? 60 : 0;
    return new DOMRect(0, 0, wide, 40);
  });
}

function Bar() {
  const [round, setRound] = useState(0);
  const tools: Tool[] = ['One', 'Two', 'Three', 'Four', 'Five'].map((name, index) => ({
    id: name,
    group: 'all',
    rank: index === 0 ? 'pinned' : index,
    node: <ToolbarButton aria-label={name}>{name[0]}</ToolbarButton>,
  }));
  return (
    <>
      <FittedToolbar label="Test tools" tools={tools} />
      <button type="button" onClick={() => setRound(round + 1)}>
        Lay out again {round}
      </button>
    </>
  );
}

function inMenu(name: string): boolean {
  return button(name).closest('[role="toolbar"]') === null;
}

describe('a measured toolbar', () => {
  it('sends what its width cannot hold to More, and brings it back when there is room', async () => {
    const width = { current: 260 };
    layOut(width);
    render(<Bar />);
    await settle();
    // Five tools of 60 need 316 px; with More, three of them fit in 260.
    expect(['One', 'Two', 'Three', 'Four', 'Five'].map(inMenu)).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(button('More tools').getAttribute('aria-expanded')).toBe('false');

    width.current = 400;
    await click(button('Lay out again 0'));
    await settle();
    expect(['One', 'Two', 'Three', 'Four', 'Five'].map(inMenu)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(hasText('More tools')).toBe(false);
  });
});

/** The More menu's panel. */
function morePanel(): HTMLElement {
  const panel = document.getElementById(button('More tools').getAttribute('aria-controls') ?? '');
  if (panel === null) throw new Error('No More menu.');
  return panel;
}

function shown(element: HTMLElement): boolean {
  return !element.className.split(' ').includes('hidden');
}

describe('the chart toolbar on a phone', () => {
  it('keeps the chart’s own tools in the bar, and reaches the rest from More', async () => {
    viewport(375, true, 'coarse');
    await renderChart('/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles');
    const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Chart tools"]');
    if (bar === null) throw new Error('No toolbar.');
    for (const name of ['Indicators', 'Chart type: Candles', 'Drawing tools', 'More tools']) {
      expect(button(name, bar).closest('[role="toolbar"]')).toBe(bar);
    }
    expect(hasText('BTCUSDT', bar)).toBe(true);
    expect(button('Timeframe: One-hour candles', bar)).toBeDefined();

    const panel = morePanel();
    expect(shown(panel)).toBe(false);
    for (const name of [
      'Compare markets',
      'Create price alert',
      'Show paper trading',
      'Undo',
      'Redo',
      'Chart grid: 1 chart',
      'Link charts',
    ]) {
      expect(button(name, panel).textContent, name).toContain(name);
    }

    await click(button('More tools'));
    expect(shown(panel)).toBe(true);
    expect(button('More tools').getAttribute('aria-expanded')).toBe('true');
    await click(button('Show paper trading', panel));
    await settle();
    expect(usePaperUi.getState().panelOpen).toBe(true);
    expect(shown(panel), 'a plain action puts the menu away').toBe(false);
  });

  it('opens a tool’s own menu from More and keeps More open; a tap outside puts it away', async () => {
    viewport(375, true, 'coarse');
    await renderChart('/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles');
    await click(button('More tools'));
    const panel = morePanel();
    await openMenu(button('Chart grid: 1 chart', panel));
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Chart grid');
    expect(shown(panel)).toBe(true);
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await settle();
    expect(shown(panel)).toBe(false);
  });

  it('keeps every tool in the bar on a desktop the test cannot measure', async () => {
    await renderChart('/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles');
    expect(hasText('More tools')).toBe(false);
    expect(button('Create price alert').closest('[role="toolbar"]')).not.toBeNull();
  });
});

describe('every page on a phone', () => {
  it('opens each page of the navigation, by touch, with the tab bar under it', async () => {
    viewport(375, true, 'coarse');
    const server = new FakeServer();
    server.password = 'a test passphrase';
    server.signedIn = true;
    const features = appFeatures();
    const app = renderApp({ server, path: '/about', features });
    const entries = navEntries(features);
    expect(entries.map((entry) => entry.to)).toEqual([
      '/chart',
      '/watchlist',
      '/alerts',
      '/pine',
      '/portfolio',
      '/settings',
      '/about',
    ]);
    for (const entry of entries) {
      await act(async () => {
        await app.router.navigate(entry.to);
      });
      const end = Date.now() + 10_000;
      const main = () => document.querySelector('main');
      while ((main()?.textContent ?? '') === '' && Date.now() < end) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
      await settle();
      expect(main()?.textContent, entry.to).not.toBe('');
      expect(hasText('This page didn’t load'), entry.to).toBe(false);
      expect(document.querySelector('nav[aria-label="Main"]'), entry.to).not.toBeNull();
      expect(hasText('More'), `${entry.to} has the tab bar`).toBe(true);
    }
  });
});
